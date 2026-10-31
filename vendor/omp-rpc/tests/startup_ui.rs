#![cfg(unix)]

use std::{io::{BufRead, BufReader, Write}, os::unix::net::UnixStream, sync::mpsc, thread, time::Duration};
use omp_rpc::{Client, ClientOptions, Error, Event, RpcInbound};
use serde_json::{json, Value};

fn options() -> ClientOptions {
    ClientOptions { ready_timeout: Duration::from_secs(5), default_timeout: Duration::from_secs(5), ..ClientOptions::default() }
}

// Negotiation is deliberately held until the extension receives its real reply.
// Moving the callback after negotiation deadlocks this exchange and fails the test.
#[test]
fn a_dialog_can_be_answered_before_negotiation_completes() {
    let (host, mut peer) = UnixStream::pair().unwrap();
    let writer = host.try_clone().unwrap();
    peer.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let server = thread::spawn(move || {
        writeln!(peer, "{}", json!({"type":"ready","protocolVersion":1,"supportedProtocolVersions":[1,2],"maxFrameBytes":1048576,"maxReassembledFrameBytes":67108864})).unwrap();
        writeln!(peer, "{}", json!({"type":"extension_ui_request","id":"startup-confirm","method":"confirm","title":"Startup","message":"Continue?"})).unwrap();
        let mut reader = BufReader::new(peer.try_clone().unwrap());
        let mut negotiation = None;
        let mut answered = false;
        while negotiation.is_none() || !answered {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            let frame: Value = serde_json::from_str(&line).unwrap();
            if frame["type"] == "negotiate_protocol" { negotiation = Some(frame["id"].clone()); }
            if frame["type"] == "extension_ui_response" {
                answered = frame["id"] == "startup-confirm" && frame["confirmed"] == true;
            }
        }
        writeln!(peer, "{}", json!({"type":"response","id":negotiation.unwrap(),"command":"negotiate_protocol","success":true,"data":{"protocolVersion":2}})).unwrap();
        answered
    });
    let client = Client::from_io_with_events(host, writer, options(), |sender, events| {
        thread::spawn(move || {
            for event in events {
                if let Event::Notification(notification) = event {
                    let frame = serde_json::to_value(notification).unwrap();
                    if frame["type"] == "extension_ui_request" {
                        let answer: RpcInbound = serde_json::from_value(json!({"type":"extension_ui_response","id":"startup-confirm","confirmed":true})).unwrap();
                        sender.send(&answer).unwrap();
                        break;
                    }
                }
            }
        });
    }).unwrap();
    assert_eq!(client.protocol_version(), 2);
    assert!(server.join().unwrap());
    client.close().unwrap();
}

// Cancellation must wake the constructor even if ready never arrives.
#[test]
fn cancellation_releases_a_constructor_waiting_for_ready() {
    let (host, _peer) = UnixStream::pair().unwrap();
    let writer = host.try_clone().unwrap();
    let (done_tx, done_rx) = mpsc::channel();
    thread::spawn(move || {
        let result = Client::from_io_with_events(host, writer, options(), |sender, _events| sender.cancel_connect());
        done_tx.send(matches!(result, Err(Error::Closed))).unwrap();
    });
    assert!(done_rx.recv_timeout(Duration::from_secs(1)).expect("cancel must not wait for ready timeout"));
}

// Cancellation also wakes the correlated negotiation call, and the retained
// handle cannot accidentally write a late approval into a closed transport.
#[test]
fn cancellation_releases_negotiation_and_rejects_late_answers() {
    let (host, mut peer) = UnixStream::pair().unwrap();
    let writer = host.try_clone().unwrap();
    let (sender_tx, sender_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    thread::spawn(move || {
        let result = Client::from_io_with_events(host, writer, options(), |sender, _events| { sender_tx.send(sender).unwrap(); });
        done_tx.send(matches!(result, Err(Error::Closed))).unwrap();
    });
    writeln!(peer, "{}", json!({"type":"ready","protocolVersion":1,"supportedProtocolVersions":[1,2],"maxFrameBytes":1048576,"maxReassembledFrameBytes":67108864})).unwrap();
    peer.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let mut line = String::new();
    BufReader::new(peer.try_clone().unwrap()).read_line(&mut line).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&line).unwrap()["type"], "negotiate_protocol");
    let sender = sender_rx.recv().unwrap();
    sender.cancel_connect();
    assert!(done_rx.recv_timeout(Duration::from_secs(1)).expect("cancel must not wait for negotiation timeout"));
    let answer = serde_json::from_value(json!({"type":"extension_ui_response","id":"old","confirmed":true})).unwrap();
    assert!(matches!(sender.send(&answer), Err(Error::Closed)));
}

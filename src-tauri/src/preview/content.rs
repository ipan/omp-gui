use crate::contract::{AppError, AppResult};
use std::path::Path;

pub const TEXT_LIMIT: u64 = 4 * 1024 * 1024;
pub const PDF_LIMIT: u64 = 128 * 1024 * 1024;

pub fn validate_text(
    reader: &mut impl std::io::Read,
    expected_size: u64,
    prefix: &[u8],
) -> AppResult<()> {
    let encoding = if prefix.starts_with(&[0xff, 0xfe]) {
        encoding_rs::UTF_16LE
    } else if prefix.starts_with(&[0xfe, 0xff]) {
        encoding_rs::UTF_16BE
    } else {
        encoding_rs::UTF_8
    };
    let mut decoder = encoding.new_decoder_with_bom_removal();
    let mut input = [0u8; 8192];
    let mut output = [0u8; 32768];
    let mut total = 0;
    loop {
        let count = reader
            .read(&mut input)
            .map_err(crate::workspace::access::io_error)?;
        total += count as u64;
        if total > TEXT_LIMIT || total > expected_size {
            return Err(AppError::new(
                "fileChanged",
                "File changed while opening; select it again",
            ));
        }
        let mut consumed = 0;
        loop {
            let (result, read, written) = decoder.decode_to_utf8_without_replacement(
                &input[consumed..count],
                &mut output,
                count == 0,
            );
            consumed += read;
            if output[..written]
                .iter()
                .any(|byte| *byte < 0x09 || (0x0e..0x20).contains(byte))
            {
                return Err(AppError::new("binary", "This file contains binary data"));
            }
            match result {
                encoding_rs::DecoderResult::InputEmpty => break,
                encoding_rs::DecoderResult::OutputFull => continue,
                encoding_rs::DecoderResult::Malformed(_, _) => {
                    return Err(AppError::new(
                        "unsupportedEncoding",
                        "Only valid UTF-8 or BOM-marked UTF-16 text is supported",
                    ));
                }
            }
        }
        if count == 0 {
            break;
        }
    }
    if total != expected_size {
        return Err(AppError::new(
            "fileChanged",
            "File changed while opening; select it again",
        ));
    }
    Ok(())
}

pub fn classify(name: &str, prefix: &[u8]) -> AppResult<(&'static str, &'static str)> {
    let extension = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if prefix.starts_with(b"%PDF-") {
        return Ok(("pdf", "application/pdf"));
    }
    if extension == "pdf" {
        return Err(AppError::new(
            "malformed",
            "The file does not have a valid PDF header",
        ));
    }
    let office = match extension.as_str() {
        "doc" => Some("application/msword"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "ppt" => Some("application/vnd.ms-powerpoint"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "xls" => Some("application/vnd.ms-excel"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        _ => None,
    };
    if let Some(mime) = office {
        return Ok(("external", mime));
    }
    if !prefix.starts_with(&[0xff, 0xfe])
        && !prefix.starts_with(&[0xfe, 0xff])
        && prefix
            .iter()
            .any(|byte| *byte == 0 || *byte < 0x09 || (0x0e..0x20).contains(byte))
    {
        return Ok(("binary", "application/octet-stream"));
    }
    Ok(match extension.as_str() {
        "md" | "markdown" => ("markdown", "text/markdown"),
        "html" | "htm" => ("html", "text/html"),
        _ => ("text", "text/plain"),
    })
}

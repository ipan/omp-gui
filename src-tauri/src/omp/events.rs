use crate::contract::{AppError, AppResult};
use omp_rpc::RpcInbound;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

struct Dialog {
    request: Value,
    deadline: Option<Instant>,
}

#[derive(Default)]
pub(super) struct Interactions {
    dialogs: HashMap<String, Dialog>,
    pub(super) prompts: HashSet<String>,
    used_prompt_ids: HashSet<String>,
    pub(super) settled: bool,
    pub(super) revision: u64,
}

impl Interactions {
    pub(super) fn apply_state(&mut self, settled: bool) {
        self.settled = settled && self.prompts.is_empty();
    }

    pub(super) fn begin_prompt(&mut self, id: &str, text: &str) -> AppResult<()> {
        if text.trim().is_empty() {
            return Err(AppError::new("invalidPrompt", "A prompt must contain text"));
        }
        if id.is_empty() || id.len() > 256 || id.starts_with("req_") {
            return Err(AppError::new(
                "invalidRequestId",
                "Use a nonempty application request ID (req_ is reserved by the RPC client)",
            ));
        }
        if !self.used_prompt_ids.insert(id.to_owned()) {
            return Err(AppError::new(
                "duplicateRequest",
                "This prompt request ID was already used; prompts are never automatically retried",
            ));
        }
        self.prompts.insert(id.to_owned());
        self.settled = false;
        self.revision += 1;
        Ok(())
    }

    pub(super) fn observe(&mut self, frame: &Value) {
        self.revision += 1;
        match frame["type"].as_str() {
            Some("extension_ui_request") => {
                let Some(id) = frame["id"].as_str() else {
                    return;
                };
                match frame["method"].as_str() {
                    Some("select" | "confirm" | "input" | "editor" | "ask") => {
                        let deadline = frame["timeout"]
                            .as_u64()
                            .and_then(|ms| Instant::now().checked_add(Duration::from_millis(ms)));
                        self.dialogs.insert(
                            id.into(),
                            Dialog {
                                request: frame.clone(),
                                deadline,
                            },
                        );
                    }
                    Some("cancel") => {
                        if let Some(target) = frame["targetId"].as_str() {
                            self.dialogs.remove(target);
                        }
                    }
                    _ => {}
                }
            }
            Some("agent_start" | "turn_start" | "auto_compaction_start" | "auto_retry_start") => {
                self.settled = false
            }
            Some("session_settled") => self.settled = self.prompts.is_empty(),
            Some("prompt_result") => {
                if let Some(id) = frame["id"].as_str() {
                    if self.prompts.remove(id) {
                        self.settled = frame["sessionSettled"].as_bool() == Some(true)
                            && self.prompts.is_empty();
                    }
                }
            }
            Some("response")
                if frame["command"] == "prompt"
                    && (frame["success"] == false
                        || (frame["success"] == true
                            && frame["data"]["agentInvoked"] == false)) =>
            {
                if let Some(id) = frame["id"].as_str() {
                    self.prompts.remove(id);
                }
                // Authoritative state determines quiescence after rejection or local completion.
            }
            _ => {}
        }
    }

    pub(super) fn take_answer(&mut self, id: &str, answer: &Value) -> AppResult<RpcInbound> {
        let dialog = self
            .dialogs
            .get(id)
            .ok_or_else(|| AppError::new("staleDialog", "This dialog is no longer pending"))?;
        if dialog
            .deadline
            .is_some_and(|deadline| deadline <= Instant::now())
            && answer["cancelled"] != true
        {
            return Err(AppError::new(
                "staleDialog",
                "The dialog deadline has elapsed",
            ));
        }
        let mut payload = validate_answer(&dialog.request, answer)?;
        payload["type"] = json!("extension_ui_response");
        payload["id"] = json!(id);
        let frame = serde_json::from_value(payload)?;
        self.dialogs.remove(id);
        Ok(frame)
    }

    pub(super) fn expire(&mut self, now: Instant) -> Vec<(String, RpcInbound)> {
        let ids: Vec<_> = self
            .dialogs
            .iter()
            .filter(|(_, dialog)| dialog.deadline.is_some_and(|deadline| deadline <= now))
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter().map(|id| {
            self.dialogs.remove(&id);
            let frame = serde_json::from_value(json!({"type":"extension_ui_response","id":id,"cancelled":true,"timedOut":true})).expect("fixed cancel frame matches the pinned schema");
            (id, frame)
        }).collect()
    }

    pub(super) fn clear(&mut self) {
        self.dialogs.clear();
        self.prompts.clear();
        self.settled = false;
    }
}

fn invalid_answer() -> AppError {
    AppError::new(
        "invalidDialogAnswer",
        "The answer does not match the pending dialog",
    )
}

fn validate_answer(request: &Value, answer: &Value) -> AppResult<Value> {
    let object = answer.as_object().ok_or_else(invalid_answer)?;
    // Reject ambiguous cross-variant payloads rather than relying on the wire
    // union's first-decodable-member behavior (value would win over confirmed).
    if answer["cancelled"] == true {
        if object
            .keys()
            .any(|key| key != "cancelled" && key != "timedOut")
            || object.get("timedOut").is_some_and(|v| !v.is_boolean())
        {
            return Err(invalid_answer());
        }
        return Ok(answer.clone());
    }
    match request["method"].as_str() {
        Some("confirm") if object.len() == 1 && answer["confirmed"].is_boolean() => {}
        Some("input" | "editor") if object.len() == 1 && answer["value"].is_string() => {}
        Some("select")
            if object.len() == 1
                && answer["value"].is_string()
                && request["options"]
                    .as_array()
                    .is_some_and(|options| options.contains(&answer["value"])) => {}
        Some("ask") if object.len() == 1 => {
            let questions = request["questions"].as_array().ok_or_else(invalid_answer)?;
            let answers = answer["answers"].as_array().ok_or_else(invalid_answer)?;
            if questions.len() != answers.len() {
                return Err(invalid_answer());
            }
            for (question, answer) in questions.iter().zip(answers) {
                if question["id"] != answer["id"] {
                    return Err(invalid_answer());
                }
                let object = answer.as_object().ok_or_else(invalid_answer)?;
                if object
                    .keys()
                    .any(|key| !matches!(key.as_str(), "id" | "selectedOptions" | "customInput"))
                    || object.get("customInput").is_some_and(|v| !v.is_string())
                {
                    return Err(invalid_answer());
                }
                let selected = answer["selectedOptions"]
                    .as_array()
                    .ok_or_else(invalid_answer)?;
                if question["multi"] != true && selected.len() > 1 {
                    return Err(invalid_answer());
                }
                let options = question["options"].as_array().ok_or_else(invalid_answer)?;
                let mut unique = HashSet::new();
                for value in selected {
                    let label = value.as_str().ok_or_else(invalid_answer)?;
                    if !unique.insert(label)
                        || !options.iter().any(|option| option["label"] == label)
                    {
                        return Err(invalid_answer());
                    }
                }
            }
        }
        _ => return Err(invalid_answer()),
    }
    Ok(answer.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // Admission and agent_end are not proof that background work is drained.
    #[test]
    fn prompt_admission_and_agent_end_do_not_settle_work() {
        let mut state = Interactions::default();
        state.apply_state(true);
        state.begin_prompt("gui-prompt", "work").unwrap();
        state.observe(
            &json!({"type":"response","id":"gui-prompt","command":"prompt","success":true}),
        );
        state.observe(&json!({"type":"agent_end","messages":[]}));
        assert!(!state.settled);
        state.observe(&json!({"type":"prompt_result","id":"gui-prompt","sessionSettled":false,"status":"completed"}));
        assert!(!state.settled);
        state.observe(&json!({"type":"session_settled"}));
        assert!(state.settled);
    }

    #[test]
    fn unrelated_prompt_result_cannot_complete_the_current_request() {
        let mut state = Interactions::default();
        state.begin_prompt("mine", "work").unwrap();
        state.observe(&json!({"type":"prompt_result","id":"someone-else","sessionSettled":true,"status":"completed"}));
        assert!(state.prompts.contains("mine"));
        assert!(!state.settled);
        assert!(state.begin_prompt("mine", "again").is_err());
    }

    #[test]
    fn cancelled_dialog_cannot_be_answered_later() {
        let mut state = Interactions::default();
        state.observe(&json!({"type":"extension_ui_request","id":"approval","method":"confirm","title":"Proceed","message":"Run?"}));
        state.observe(&json!({"type":"extension_ui_request","id":"cancel","method":"cancel","targetId":"approval"}));
        assert_eq!(
            state
                .take_answer("approval", &json!({"confirmed":true}))
                .unwrap_err()
                .code,
            "staleDialog"
        );
    }

    #[test]
    fn invalid_answer_keeps_the_real_pending_dialog_available() {
        let mut state = Interactions::default();
        state.observe(&json!({"type":"extension_ui_request","id":"pick","method":"select","title":"Choose","options":["one","two"]}));
        assert!(
            state
                .take_answer("pick", &json!({"value":"injected"}))
                .is_err()
        );
        let answer = state.take_answer("pick", &json!({"value":"two"})).unwrap();
        assert_eq!(
            serde_json::to_value(answer).unwrap(),
            json!({"type":"extension_ui_response","id":"pick","value":"two"})
        );
        assert!(state.take_answer("pick", &json!({"value":"one"})).is_err());
    }

    #[test]
    fn structured_answers_must_match_question_order_options_and_cardinality() {
        let mut state = Interactions::default();
        state.observe(&json!({"type":"extension_ui_request","id":"ask","method":"ask","questions":[{"id":"q","question":"Which?","multi":false,"options":[{"label":"a"},{"label":"b"}]}]}));
        assert!(
            state
                .take_answer(
                    "ask",
                    &json!({"answers":[{"id":"q","selectedOptions":["a","b"]}]})
                )
                .is_err()
        );
        assert!(
            state
                .take_answer(
                    "ask",
                    &json!({"answers":[{"id":"not-q","selectedOptions":["a"]}]})
                )
                .is_err()
        );
        assert!(
            state
                .take_answer(
                    "ask",
                    &json!({"answers":[{"id":"q","selectedOptions":["a"],"customInput":"detail"}]})
                )
                .is_ok()
        );
    }

    #[test]
    fn expired_dialog_is_cancelled_and_cannot_later_approve() {
        let mut state = Interactions::default();
        state.observe(&json!({"type":"extension_ui_request","id":"deadline","method":"confirm","title":"Approval","message":"Run?","timeout":1}));
        let expired = state.expire(Instant::now() + Duration::from_secs(1));
        assert_eq!(expired.len(), 1);
        assert_eq!(
            serde_json::to_value(&expired[0].1).unwrap(),
            json!({"type":"extension_ui_response","id":"deadline","cancelled":true,"timedOut":true})
        );
        assert!(
            state
                .take_answer("deadline", &json!({"confirmed":true}))
                .is_err()
        );
    }

    #[test]
    fn locally_handled_prompt_ack_releases_only_its_own_pending_request() {
        let mut state = Interactions::default();
        state.begin_prompt("local", "/fixture-command").unwrap();
        state.observe(&json!({"type":"response","id":"foreign","command":"prompt","success":true,"data":{"agentInvoked":false}}));
        state.apply_state(true);
        assert!(!state.settled);
        state.observe(&json!({"type":"response","id":"local","command":"prompt","success":true,"data":{"agentInvoked":false}}));
        assert!(state.prompts.is_empty());
        state.apply_state(false);
        assert!(
            !state.settled,
            "local completion does not imply global quiescence"
        );
        state.apply_state(true);
        assert!(state.settled);
    }
}

//! What this device does with a program's requests, as Desktop does with them: a copy goes to the
//! pasteboard unless the person turned that off, the pasteboard is read only once the person
//! allowed it. Only the Pane on screen, in the focus the request was raised under, acts on one,
//! and only within the time it has left.
use spaceterm_client::pane::effects::{Completion, Effect, MAX_CLIPBOARD_BYTES, Request};
use std::time::{Duration, Instant};

/// The most time the Machine gives a request: one claiming more is not from its Machine.
const MAX_REMAINING_MS: u32 = 1000;

/// What the person lets programs do with this device's clipboard: Desktop's Privacy settings,
/// which let programs copy and keep them from reading until the person allows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct ClipboardAccess {
    pub writes: bool,
    pub reads: bool,
}

impl Default for ClipboardAccess {
    fn default() -> Self {
        Self {
            writes: true,
            reads: false,
        }
    }
}

/// What the terminal knows as a request arrives.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Facts {
    /// The focus generation the channel holds now.
    pub(crate) focus: u64,
    /// The Pane shows, so the person is in it.
    pub(crate) visible: bool,
    pub(crate) access: ClipboardAccess,
}

/// What to do with one request.
#[derive(Debug)]
pub(crate) enum Action {
    /// Answer it with this, doing nothing else.
    Complete(Completion),
    /// Put the text on the pasteboard, then answer that it was written.
    Write(String),
    /// Ask the platform for the pasteboard's text, which answers it until the deadline.
    Read(Instant),
    /// Nothing, and no answer is due.
    Ignore,
}

/// What to do with `request`.
pub(crate) fn decide(request: &Request, facts: Facts, now: Instant) -> Action {
    let current = facts.visible
        && request.generation == facts.focus
        && (1..=MAX_REMAINING_MS).contains(&request.remaining_ms);
    let denied = Action::Complete(Completion::Denied);
    match &request.effect {
        Effect::ClipboardWrite { text, .. }
            if current && facts.access.writes && text.len() <= MAX_CLIPBOARD_BYTES =>
        {
            Action::Write(text.clone())
        }
        Effect::ClipboardRead { .. } if current && facts.access.reads => {
            Action::Read(now + Duration::from_millis(u64::from(request.remaining_ms)))
        }
        Effect::ClipboardWrite { .. }
        | Effect::ClipboardRead { .. }
        | Effect::PermissionSetup { .. } => denied,
        // A bell, a finished command and a revealed Pane need no answer.
        Effect::Bell | Effect::CommandFinished { .. } | Effect::Reveal(_) => Action::Ignore,
    }
}

/// What a read of the pasteboard answers: `text` is its text, empty when it has none, as Desktop
/// answers, or `None` where the person kept it from this app. More than a program may receive is
/// denied too.
pub(crate) fn read_completion(text: Option<String>) -> Completion {
    match text {
        Some(text) if text.len() <= MAX_CLIPBOARD_BYTES => Completion::Text(text),
        _ => Completion::Denied,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_client::pane::effects::ClipboardTarget;

    fn request(effect: Effect) -> Request {
        Request {
            id: 1,
            generation: 4,
            remaining_ms: 1000,
            effect,
        }
    }

    fn write(text: &str) -> Request {
        request(Effect::ClipboardWrite {
            target: ClipboardTarget::Standard,
            text: text.to_owned(),
        })
    }

    fn read() -> Request {
        request(Effect::ClipboardRead {
            target: ClipboardTarget::Default,
        })
    }

    fn facts(access: ClipboardAccess) -> Facts {
        Facts {
            focus: 4,
            visible: true,
            access,
        }
    }

    fn denied(action: &Action) -> bool {
        matches!(action, Action::Complete(Completion::Denied))
    }

    #[test]
    fn programs_copy_by_default_and_read_only_once_allowed() {
        let now = Instant::now();
        let default = facts(ClipboardAccess::default());
        assert!(matches!(
            decide(&write("hello"), default, now),
            Action::Write(text) if text == "hello"
        ));
        assert!(denied(&decide(&read(), default, now)));
        let allowed = facts(ClipboardAccess {
            writes: false,
            reads: true,
        });
        assert!(denied(&decide(&write("hello"), allowed, now)));
        assert!(matches!(
            decide(&read(), allowed, now),
            Action::Read(deadline) if deadline == now + Duration::from_secs(1)
        ));
    }

    #[test]
    fn a_request_outside_the_pane_on_screen_or_its_time_is_denied() {
        let now = Instant::now();
        let all = ClipboardAccess {
            writes: true,
            reads: true,
        };
        let hidden = Facts {
            visible: false,
            ..facts(all)
        };
        let refocused = Facts {
            focus: 5,
            ..facts(all)
        };
        for facts in [hidden, refocused] {
            assert!(denied(&decide(&write("hello"), facts, now)));
            assert!(denied(&decide(&read(), facts, now)));
        }
        for remaining_ms in [0, MAX_REMAINING_MS + 1] {
            let late = Request {
                remaining_ms,
                ..write("hello")
            };
            assert!(denied(&decide(&late, facts(all), now)));
        }
    }

    #[test]
    fn a_copy_larger_than_a_program_may_send_is_denied() {
        let now = Instant::now();
        let text = "a".repeat(MAX_CLIPBOARD_BYTES + 1);
        let decided = decide(&write(&text), facts(ClipboardAccess::default()), now);
        assert!(denied(&decided));
        assert!(matches!(read_completion(Some(text)), Completion::Denied));
        assert!(matches!(read_completion(None), Completion::Denied));
    }
}

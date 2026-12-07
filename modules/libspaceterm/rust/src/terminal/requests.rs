//! What this device does with a program's requests, as Desktop does with them: a copy goes to the
//! pasteboard unless the person turned that off, the pasteboard is read only once the person
//! allowed it, and a bell rings at most once in `BELL_RATE_LIMIT`. Only the Pane on screen, in
//! the focus the request was raised under, acts on one, and only within the time it has left;
//! none while a paste confirmation holds its focus.
use spaceterm_client::pane::effects::{Completion, Effect, MAX_CLIPBOARD_BYTES, Request};
use std::time::{Duration, Instant};

/// Bells closer together than this ring once, as on Desktop.
const BELL_RATE_LIMIT: Duration = Duration::from_millis(100);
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
    /// A paste confirmation holds the Pane's focus, as Desktop's dialog takes it from the
    /// terminal.
    pub(crate) confirming: bool,
    pub(crate) access: ClipboardAccess,
}

/// What to do with one request.
#[derive(Debug)]
pub(crate) enum Action {
    /// Answer it with this, doing nothing else.
    Complete(Completion),
    /// Put the text on the pasteboard, then answer whether it was written, until the deadline.
    Write(Instant, String),
    /// Ask the platform for the pasteboard's text, which answers it until the deadline.
    Read(Instant),
    Bell,
    /// Nothing, and no answer is due.
    Ignore,
}

/// Decides requests in the order they come, keeping when the last bell rang.
#[derive(Default)]
pub(crate) struct Effects {
    last_bell: Option<Instant>,
}

impl Effects {
    pub(crate) fn decide(&mut self, request: &Request, facts: Facts, now: Instant) -> Action {
        let current = facts.visible
            && !facts.confirming
            && request.generation == facts.focus
            && (1..=MAX_REMAINING_MS).contains(&request.remaining_ms);
        let denied = Action::Complete(Completion::Denied);
        let deadline = now + Duration::from_millis(u64::from(request.remaining_ms));
        match &request.effect {
            Effect::ClipboardWrite { text, .. }
                if current && facts.access.writes && text.len() <= MAX_CLIPBOARD_BYTES =>
            {
                Action::Write(deadline, text.clone())
            }
            Effect::ClipboardRead { .. } if current && facts.access.reads => Action::Read(deadline),
            Effect::ClipboardWrite { .. }
            | Effect::ClipboardRead { .. }
            | Effect::PermissionSetup { .. } => denied,
            Effect::Bell if current => {
                let storm = self
                    .last_bell
                    .is_some_and(|last| now.saturating_duration_since(last) < BELL_RATE_LIMIT);
                if storm {
                    return Action::Ignore;
                }
                self.last_bell = Some(now);
                Action::Bell
            }
            // A finished command in the Pane the person is in asks for nothing, as on Desktop.
            Effect::Bell | Effect::CommandFinished { .. } | Effect::Reveal(_) => Action::Ignore,
        }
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
            confirming: false,
            access,
        }
    }

    fn denied(action: &Action) -> bool {
        matches!(action, Action::Complete(Completion::Denied))
    }

    #[test]
    fn programs_copy_by_default_and_read_only_once_allowed() {
        let now = Instant::now();
        let mut effects = Effects::default();
        let default = facts(ClipboardAccess::default());
        assert!(matches!(
            effects.decide(&write("hello"), default, now),
            Action::Write(deadline, text)
                if text == "hello" && deadline == now + Duration::from_secs(1)
        ));
        assert!(denied(&effects.decide(&read(), default, now)));
        let allowed = facts(ClipboardAccess {
            writes: false,
            reads: true,
        });
        assert!(denied(&effects.decide(&write("hello"), allowed, now)));
        assert!(matches!(
            effects.decide(&read(), allowed, now),
            Action::Read(deadline) if deadline == now + Duration::from_secs(1)
        ));
    }

    #[test]
    fn a_request_outside_the_pane_on_screen_or_its_time_is_denied() {
        let now = Instant::now();
        let mut effects = Effects::default();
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
        // The person decides on a paste, which a program could swap or read meanwhile.
        let confirming = Facts {
            confirming: true,
            ..facts(all)
        };
        for facts in [hidden, refocused, confirming] {
            assert!(denied(&effects.decide(&write("hello"), facts, now)));
            assert!(denied(&effects.decide(&read(), facts, now)));
        }
        for remaining_ms in [0, MAX_REMAINING_MS + 1] {
            let late = Request {
                remaining_ms,
                ..write("hello")
            };
            assert!(denied(&effects.decide(&late, facts(all), now)));
        }
    }

    #[test]
    fn a_copy_larger_than_a_program_may_send_is_denied() {
        let now = Instant::now();
        let text = "a".repeat(MAX_CLIPBOARD_BYTES + 1);
        let mut effects = Effects::default();
        let decided = effects.decide(&write(&text), facts(ClipboardAccess::default()), now);
        assert!(denied(&decided));
        assert!(matches!(read_completion(Some(text)), Completion::Denied));
        assert!(matches!(read_completion(None), Completion::Denied));
    }

    #[test]
    fn bells_closer_than_the_limit_ring_once() {
        let now = Instant::now();
        let mut effects = Effects::default();
        let shown = facts(ClipboardAccess::default());
        let bell = request(Effect::Bell);
        assert!(matches!(effects.decide(&bell, shown, now), Action::Bell));
        let storm = now + Duration::from_millis(20);
        assert!(matches!(
            effects.decide(&bell, shown, storm),
            Action::Ignore
        ));
        let later = now + Duration::from_millis(150);
        assert!(matches!(effects.decide(&bell, shown, later), Action::Bell));
        let hidden = Facts {
            visible: false,
            ..shown
        };
        let much_later = now + Duration::from_secs(5);
        assert!(matches!(
            effects.decide(&bell, hidden, much_later),
            Action::Ignore
        ));
    }
}

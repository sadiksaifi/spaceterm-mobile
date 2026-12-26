//! Which side is too old, for each Machine whose SpaceTerm Core refuses this app's work protocol.
//! The refusal itself does not say, so the Machine is asked over its service lane, which answers
//! whatever work protocol either side speaks.
use crate::inventories::Inventories;
use spaceterm_client::protocol::version::{Incompatible, ProtocolVersion, WORK, negotiate};
use spaceterm_client::{DirectConnections, DirectRouteId, DirectRouteStatus, PairedMachine};
use spaceterm_client::{RefusalReason, protocol};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How long a Machine has to say its versions, before it counts as only not connected.
const ANSWER_WAIT: Duration = Duration::from_secs(10);

/// What is known of a Machine that refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Older {
    /// The Machine has yet to answer.
    Asking,
    Known(Incompatible),
    /// The Machine did not answer.
    Unknown,
}

#[derive(Default)]
pub(crate) struct Refusals {
    /// Each refusing Machine's service lane, which every new refusal replaces, and its answer.
    asked: Mutex<HashMap<DirectRouteId, (PairedMachine, Older)>>,
}

impl Refusals {
    /// Asks each Machine that refuses and was not asked since. Runs after each change to the
    /// Machines, and tells the change listeners of each answer.
    pub(crate) fn follow(
        self: &Arc<Self>,
        connections: &DirectConnections,
        inventories: &Arc<Inventories>,
    ) {
        let refusing: Vec<_> = connections
            .routes()
            .into_iter()
            .filter(|(_, status)| refused(*status))
            .filter_map(|(id, _)| Some((id, connections.service(&id)?)))
            .collect();
        let mut asked = self.asked.lock().unwrap_or_else(|e| e.into_inner());
        asked.retain(|id, _| refusing.iter().any(|(route, _)| route == id));
        for (id, lane) in refusing {
            if asked
                .get(&id)
                .is_some_and(|(held, _)| held.same_handle(&lane))
            {
                continue;
            }
            asked.insert(id, (lane.clone(), Older::Asking));
            let (refusals, listeners) = (Arc::clone(self), Arc::clone(inventories));
            let started = std::thread::Builder::new()
                .name("libspaceterm refusal".to_owned())
                .spawn(move || {
                    let older = ask(&lane);
                    if refusals.answer(&id, &lane, older) {
                        listeners.changed();
                    }
                });
            if started.is_err()
                && let Some((_, older)) = asked.get_mut(&id)
            {
                *older = Older::Unknown;
            }
        }
    }

    /// What is known of a Machine that refused.
    pub(crate) fn older(&self, connections: &DirectConnections, id: &DirectRouteId) -> Older {
        let Some(lane) = connections.service(id) else {
            return Older::Unknown;
        };
        let asked = self.asked.lock().unwrap_or_else(|e| e.into_inner());
        match asked.get(id) {
            Some((held, older)) if held.same_handle(&lane) => *older,
            // `follow` has yet to run for this refusal.
            _ => Older::Asking,
        }
    }

    /// Keeps an answer, unless a newer refusal or a connection replaced the one it is for.
    fn answer(&self, id: &DirectRouteId, lane: &PairedMachine, answer: Older) -> bool {
        let mut asked = self.asked.lock().unwrap_or_else(|e| e.into_inner());
        match asked.get_mut(id) {
            Some((held, older)) if held.same_handle(lane) => {
                *older = answer;
                true
            }
            _ => false,
        }
    }
}

pub(crate) fn refused(status: DirectRouteStatus) -> bool {
    status == DirectRouteStatus::Refused(RefusalReason::Incompatible)
}

/// Asks a Machine for its versions and waits. It says them even when it refuses the lane too.
fn ask(lane: &PairedMachine) -> Older {
    let _ = lane.service_lane().session_by(Instant::now() + ANSWER_WAIT);
    lane.work()
        .core_versions()
        .map_or(Older::Unknown, |core: protocol::CoreVersions| {
            older_side(core.work)
        })
}

/// The side that is too old for a Machine that speaks `work`.
fn older_side(work: ProtocolVersion) -> Older {
    // A Machine updated since it refused shares the protocol, and connects when tried again.
    negotiate(&[WORK], work).map_or_else(Older::Known, |_| Older::Unknown)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_side_with_the_lower_major_is_too_old() {
        let speaks = |major| older_side(ProtocolVersion { major, minor: 0 });
        assert_eq!(
            speaks(WORK.major - 1),
            Older::Known(Incompatible::ListenerTooOld)
        );
        assert_eq!(
            speaks(WORK.major + 1),
            Older::Known(Incompatible::CallerTooOld)
        );
        assert_eq!(speaks(WORK.major), Older::Unknown);
    }
}

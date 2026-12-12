//! Each Machine's Pane preview reads, one at a time, so a slow Core never has two preview
//! requests from this device at once.
use crate::previews::{self, PanePreview};
use spaceterm_client::DirectRouteId;
use spaceterm_client::connection::link::{CoreLink, PendingReply};
use spaceterm_client::protocol::ReplyBody;
use spaceterm_client::protocol::preview::{self as protocol, Target};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// The preview reads of each paired Machine, by its route.
#[derive(Default)]
pub(crate) struct PreviewReads(Mutex<HashMap<DirectRouteId, Arc<Read>>>);

/// One Machine's reads, one at a time, with the request a read stopped waiting for while the
/// Machine had yet to answer it.
type Read = Mutex<Option<PendingReply>>;

impl PreviewReads {
    /// What the Machine at the other end of `link`, by `route`, finds of each of `asked`, by
    /// `deadline`. Up to [`protocol::MAX_WINDOW_PANES`] go in each request, and each request waits
    /// for its answer before the next. A request still unanswered at `deadline` stays held, and
    /// the Machine's next read waits for its answer before it sends anything. The rest are not
    /// sent. A route no longer `paired` reads nothing: a read that took the link before the route
    /// went would otherwise send beside the request `let_go` let go of.
    pub(crate) fn read(
        &self,
        route: DirectRouteId,
        paired: impl Fn(&DirectRouteId) -> bool,
        link: &CoreLink,
        asked: &[Target],
        deadline: Instant,
    ) -> Vec<PanePreview> {
        let read = {
            // Checked with the reads held, so `let_go` comes either before, and this reads
            // nothing, or after, and this waits for the request held.
            let mut reads = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if !paired(&route) {
                return Vec::new();
            }
            Arc::clone(reads.entry(route).or_default())
        };
        let mut unanswered = read.lock().unwrap_or_else(|e| e.into_inner());
        // The Machine answers an earlier request first, or the link ends. Its answer is old, and
        // goes with the request here.
        if let Some(earlier) = unanswered.take() {
            let left = deadline.saturating_duration_since(Instant::now());
            if earlier.wait_for(left).is_none() {
                *unanswered = Some(earlier);
                return Vec::new();
            }
        }
        let mut found = Vec::new();
        for chunk in asked.chunks(protocol::MAX_WINDOW_PANES) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            let Ok(reply) = link.read_pane_preview_windows(chunk.to_vec()) else {
                continue;
            };
            match reply.wait_for(left) {
                Some(Ok(ReplyBody::PanePreviewWindows(windows))) => {
                    found.extend(previews::previews(windows));
                }
                // Refused, as for want of room, or the link ended.
                Some(_) => {}
                // Still on its way: the next read waits for it, and the rest go then.
                None => {
                    *unanswered = Some(reply);
                    break;
                }
            }
        }
        found
    }

    /// Lets go of what the reads of `route` hold, once it is no longer paired: a request held for
    /// a later read keeps the link, and its reply once it arrives.
    pub(crate) fn let_go(&self, route: &DirectRouteId) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(route);
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::previews::PreviewRead;
    use crate::record_file::hex;
    use spaceterm_client::connection::link::LinkEvent;
    use spaceterm_client::protocol::frame::{Assembler, encode_core};
    use spaceterm_client::protocol::preview::{Anchor, PaneWindow, WindowState};
    use spaceterm_client::protocol::{
        ClientMessage, CoreMessage, Operation, RawFrame, Reply, RequestId, version,
    };
    use std::time::Duration;

    /// A Core at the other end of a link, which answers when told to.
    pub(crate) struct Core {
        pub(crate) link: CoreLink,
        assembler: Assembler,
    }

    impl Core {
        pub(crate) fn new() -> Self {
            let link = CoreLink::new(Arc::new(|_: LinkEvent| {}), Arc::new(|| {}), Instant::now());
            link.select_work(version::WORK);
            Self {
                link,
                assembler: Assembler::default(),
            }
        }

        /// The preview requests this device sent since the last call, as their ids and targets.
        pub(crate) fn requests(&mut self) -> Vec<(RequestId, Vec<Target>)> {
            let mut sent = Vec::new();
            while let Some((bytes, _)) = self.link.next_frame() {
                let frame = RawFrame::parse(&bytes).unwrap();
                if let Some(ClientMessage::Request(request)) = self.assembler.client(frame).unwrap()
                    && let Operation::PanePreviewWindows(targets) = request.operation
                {
                    sent.push((request.id, targets));
                }
            }
            sent
        }

        /// The preview requests this device sends next, waiting a while for the first.
        fn next_requests(&mut self) -> Vec<(RequestId, Vec<Target>)> {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let sent = self.requests();
                if !sent.is_empty() || Instant::now() > deadline {
                    return sent;
                }
                std::thread::yield_now();
            }
        }

        /// Answers request `id` for `targets`: each Pane's Session has not started.
        fn answer(&self, id: RequestId, targets: &[Target]) {
            let windows = targets
                .iter()
                .map(|target| PaneWindow {
                    pane: target.pane,
                    state: WindowState::NotStarted,
                })
                .collect();
            let wire = encode_core(&CoreMessage::Reply(Box::new(Reply {
                id,
                result: Ok(ReplyBody::PanePreviewWindows(windows)),
            })))
            .unwrap();
            for bytes in &wire.frames {
                self.link
                    .receive(RawFrame::parse(bytes).unwrap(), Instant::now())
                    .unwrap();
            }
        }
    }

    pub(crate) fn target(pane: u8) -> Target {
        Target {
            pane: [pane; 32],
            anchor: Anchor::TopLeft,
            columns: 40,
            rows: 10,
            known: None,
        }
    }

    pub(crate) const SHORT: Duration = Duration::from_millis(50);

    pub(crate) fn soon() -> Instant {
        Instant::now() + SHORT
    }

    const MAC: DirectRouteId = [7; 32];

    fn paired(_: &DirectRouteId) -> bool {
        true
    }

    fn not_started(pane: u8) -> PanePreview {
        PanePreview {
            pane: hex(&[pane; 32]),
            read: PreviewRead::NotStarted,
        }
    }

    #[test]
    fn the_read_after_one_that_timed_out_waits_for_its_request_and_sends_none_meanwhile() {
        let mut core = Core::new();
        let reads = PreviewReads::default();
        let asked = [target(1)];

        assert_eq!(reads.read(MAC, paired, &core.link, &asked, soon()), []);
        let first = core.requests();
        assert_eq!(first.len(), 1, "the first read sends its request");

        assert_eq!(reads.read(MAC, paired, &core.link, &asked, soon()), []);
        assert_eq!(
            core.requests(),
            [],
            "the Core has yet to answer, so the next read sends nothing"
        );

        let link = core.link.clone();
        std::thread::scope(|scope| {
            let next = scope.spawn(|| {
                let deadline = Instant::now() + Duration::from_secs(10);
                reads.read(MAC, paired, &link, &asked, deadline)
            });
            std::thread::sleep(SHORT);
            assert_eq!(core.requests(), [], "a read waits for the held request");
            let (id, targets) = &first[0];
            core.answer(*id, targets);
            let second = core.next_requests();
            assert_eq!(
                second.len(),
                1,
                "once the Core answers, the read sends its own"
            );
            assert_ne!(second[0].0, *id);
            core.answer(second[0].0, &second[0].1);
            assert_eq!(next.join().unwrap(), [not_started(1)]);
        });
    }

    #[test]
    fn a_route_let_go_reads_again_at_once_while_another_waits_for_its_held_request() {
        let mut core = Core::new();
        let reads = PreviewReads::default();
        let asked = [target(1)];
        let (gone, kept) = ([1; 32], [2; 32]);
        for route in [gone, kept] {
            reads.read(route, paired, &core.link, &asked, soon());
        }
        assert_eq!(core.requests().len(), 2);

        reads.let_go(&gone);

        reads.read(kept, paired, &core.link, &asked, soon());
        assert_eq!(
            core.requests(),
            [],
            "the kept route's request is still held"
        );
        reads.read(gone, paired, &core.link, &asked, soon());
        assert_eq!(core.requests().len(), 1, "the request it held is gone");
    }

    #[test]
    fn a_route_no_longer_paired_reads_nothing() {
        let mut core = Core::new();
        let reads = PreviewReads::default();
        let asked = [target(1)];
        assert_eq!(reads.read(MAC, |_| false, &core.link, &asked, soon()), []);
        assert_eq!(core.requests(), []);
    }
}

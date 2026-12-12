//! Each Machine's Pane preview reads, one at a time, so a slow Core never has two preview
//! requests from this device at once.
use crate::previews::{self, PanePreview};
use spaceterm_client::DirectRouteId;
use spaceterm_client::connection::link::{CoreLink, DiscardedReply};
use spaceterm_client::protocol::ReplyBody;
use spaceterm_client::protocol::preview::{self as protocol, Target};
use spaceterm_client::protocol::version::{self, ProtocolVersion};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// The preview reads of each paired Machine, by its route.
#[derive(Default)]
pub(crate) struct PreviewReads(Mutex<HashMap<DirectRouteId, Arc<Read>>>);

/// One Machine's reads, one at a time, with the request a read stopped waiting for while the
/// Machine had yet to answer it. Its reply is let go: it is dropped as it arrives.
type Read = Mutex<Option<DiscardedReply>>;

impl PreviewReads {
    /// What the Machine at the other end of `link`, by `route`, finds of each of `asked`, by
    /// `deadline`, each asked for no more cells than the Machine sends: see [`fit`]. Up to [`protocol::MAX_WINDOW_PANES`] go in each request, and each request waits
    /// for its answer before the next. A request still unanswered at `deadline` stays held, its
    /// reply let go, and the Machine's next read waits for it to arrive before it sends anything,
    /// so the Machine never has two of this device's preview requests at once. The rest are not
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
        let cells = window_cells(link.work());
        let asked: Vec<Target> = asked.iter().map(|target| fit(*target, cells)).collect();
        let mut unanswered = read.lock().unwrap_or_else(|e| e.into_inner());
        // The Machine answers an earlier request first, or the link ends. Its answer was dropped
        // as it arrived.
        if let Some(earlier) = unanswered.take() {
            let left = deadline.saturating_duration_since(Instant::now());
            if !earlier.wait_for(left) {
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
                    *unanswered = Some(reply.discard());
                    break;
                }
            }
        }
        found
    }

    /// Lets go of what the reads of `route` hold, once it is no longer paired: a request held for
    /// a later read.
    pub(crate) fn let_go(&self, route: &DirectRouteId) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(route);
    }
}

/// The most cells of one Pane's window a Machine sends on a connection at `work`: SpaceTerm Core's
/// `MAX_WINDOW_CELLS`, which grew with work 3.4 to cover a card on a 1,400 by 1,600 point window
/// at a tile's text. It is the Core's policy, not the protocol's.
fn window_cells(work: Option<ProtocolVersion>) -> usize {
    if work.is_some_and(version::ended_causes) {
        72 * 1024
    } else {
        32 * 1024
    }
}

/// `target`, asking for at most `cells`. A Core keeps the columns of a larger window and drops its
/// bottom rows, which would leave a tall card short; so a larger one asks for less both ways,
/// keeping its shape, each a multiple of 8, as the app rounds them, and at least 8.
fn fit(target: Target, cells: usize) -> Target {
    let (columns, rows) = (f64::from(target.columns), f64::from(target.rows));
    let asked = columns * rows;
    let most = cells as f64;
    if asked <= most {
        return target;
    }
    let shrink = (most / asked).sqrt();
    let within = |count: f64| (((count * shrink) / 8.0).floor() as u16 * 8).max(8);
    Target {
        columns: within(columns),
        rows: within(rows),
        ..target
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::previews::PreviewRead;
    use crate::record_file::hex;
    use crate::terminal::SessionEnded;
    use spaceterm_client::connection::link::LinkEvent;
    use spaceterm_client::pane::SessionEnd;
    use spaceterm_client::protocol::frame::{Assembler, encode_core};
    use spaceterm_client::protocol::preview::{
        Anchor, Capture, PaneWindow, Stamp, Window, WindowState,
    };
    use spaceterm_client::protocol::screen::{Cells, Colors, Row, Run, StyleRef};
    use spaceterm_client::protocol::{
        ClientMessage, CoreMessage, Operation, RawFrame, Reply, RequestId,
    };
    use std::time::Duration;

    /// A Core at the other end of a link, which answers when told to.
    pub(crate) struct Core {
        pub(crate) link: CoreLink,
        assembler: Assembler,
    }

    impl Core {
        pub(crate) fn new() -> Self {
            Self::at(version::WORK)
        }

        /// A Core whose connection selected `work`.
        fn at(work: ProtocolVersion) -> Self {
            let link = CoreLink::new(Arc::new(|_: LinkEvent| {}), Arc::new(|| {}), Instant::now());
            link.select_work(work);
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
            self.answer_with(id, targets, &WindowState::NotStarted);
        }

        /// Answers request `id` for `targets`, each Pane in `state`.
        fn answer_with(&self, id: RequestId, targets: &[Target], state: &WindowState) {
            self.deliver(&reply(id, targets, state));
        }

        /// Hands this device the frames of a reply.
        fn deliver(&self, frames: &[Vec<u8>]) {
            for bytes in frames {
                self.link
                    .receive(RawFrame::parse(bytes).unwrap(), Instant::now())
                    .unwrap();
            }
        }
    }

    /// The frames of a reply to request `id` for `targets`, each Pane in `state`.
    fn reply(id: RequestId, targets: &[Target], state: &WindowState) -> Vec<Vec<u8>> {
        let windows = targets
            .iter()
            .map(|target| PaneWindow {
                pane: target.pane,
                state: state.clone(),
            })
            .collect();
        encode_core(&CoreMessage::Reply(Box::new(Reply {
            id,
            result: Ok(ReplyBody::PanePreviewWindows(windows)),
        })))
        .unwrap()
        .frames
    }

    /// The bytes allocated and not yet freed on each thread, counted by the tests' allocator.
    mod live {
        use std::alloc::{GlobalAlloc, Layout, System};
        use std::cell::Cell;

        thread_local! {
            static BYTES: Cell<isize> = const { Cell::new(0) };
        }

        struct Counting;

        // SAFETY: it hands every call to the system's allocator, and only counts.
        unsafe impl GlobalAlloc for Counting {
            unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
                count(layout.size().cast_signed());
                // SAFETY: the caller keeps `alloc`'s contract.
                unsafe { System.alloc(layout) }
            }

            unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
                count(-layout.size().cast_signed());
                // SAFETY: the caller keeps `dealloc`'s contract.
                unsafe { System.dealloc(at, layout) }
            }
        }

        fn count(bytes: isize) {
            // A thread whose locals are gone counts nothing more.
            let _ = BYTES.try_with(|live| live.set(live.get() + bytes));
        }

        #[global_allocator]
        static COUNTING: Counting = Counting;

        /// The bytes this thread allocated and has not freed.
        pub(super) fn on_this_thread() -> isize {
            BYTES.with(Cell::get)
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

    /// A live Session's screen `columns` by `rows`, every cell of it text, and row `n` starting
    /// with `n`.
    fn full_screen(columns: u16, rows: u16) -> WindowState {
        WindowState::Live {
            session: [9; 32],
            capture: Capture::Screen(Window {
                stamp: Stamp(1),
                source_columns: columns,
                source_rows: rows,
                columns,
                row_count: rows,
                colors: Colors {
                    foreground: [255; 3],
                    background: [0; 3],
                    cursor: [255; 3],
                    cursor_text: [0; 3],
                    palette: vec![[0x80; 3]; 256],
                    foreground_overridden: false,
                    background_overridden: false,
                    cursor_overridden: false,
                    palette_overrides: [0; 4],
                },
                reversed: false,
                rows: (0..rows)
                    .map(|index| {
                        let mut text = format!("{index:<8}");
                        text.push_str(&"x".repeat(usize::from(columns) - text.len()));
                        Row {
                            index,
                            wrapped: false,
                            runs: vec![Run {
                                style: StyleRef::Default,
                                link: None,
                                text,
                                cells: Cells::Narrow,
                            }],
                        }
                    })
                    .collect(),
            }),
        }
    }

    /// A Machine sends the whole window a read asked for, at its connection's budget, and the read
    /// brings all of it: every column, and every row down to the last.
    #[test]
    fn a_read_brings_the_whole_window_the_machine_sends_at_either_budget() {
        let whole = |work| {
            let mut core = Core::at(work);
            let reads = PreviewReads::default();
            let asked = [Target {
                columns: 376,
                rows: 184,
                ..target(1)
            }];
            let link = core.link.clone();
            let found = std::thread::scope(|scope| {
                let read = scope.spawn(|| {
                    let deadline = Instant::now() + Duration::from_secs(10);
                    reads.read(MAC, paired, &link, &asked, deadline)
                });
                let (id, targets) = core.next_requests().remove(0);
                let (columns, rows) = (targets[0].columns, targets[0].rows);
                core.answer_with(id, &targets, &full_screen(columns, rows));
                read.join().unwrap()
            });
            let [
                PanePreview {
                    read: PreviewRead::Screen { screen },
                    ..
                },
            ] = &found[..]
            else {
                panic!("no screen: {found:?}");
            };
            let last = screen.rows.last().map(|runs| runs[0].text.clone());
            (
                screen.columns,
                screen.row_count,
                screen.rows.len(),
                last.as_deref().map(|text| text[..8].trim_end().to_owned()),
                last.map(|text| text.len()),
            )
        };
        let work_3_3 = ProtocolVersion { major: 3, minor: 3 };
        assert_eq!(
            whole(version::WORK),
            (376, 184, 184, Some("183".to_owned()), Some(376))
        );
        assert_eq!(
            whole(work_3_3),
            (256, 120, 120, Some("119".to_owned()), Some(256))
        );
    }

    #[test]
    fn a_reply_that_arrives_after_its_read_stopped_waiting_is_dropped_as_it_arrives() {
        let mut core = Core::new();
        let reads = PreviewReads::default();
        let (columns, rows) = (320, 200);
        let asked = [Target {
            columns,
            rows,
            ..target(1)
        }];
        reads.read(MAC, paired, &core.link, &asked, soon());
        let (id, targets) = core.requests().remove(0);

        // A whole screen of text, which this device would hold were the reply kept.
        let text = usize::from(columns) * usize::from(rows);
        let screen = full_screen(columns, rows);
        let frames = reply(id, &targets, &screen);

        let before = live::on_this_thread();
        core.deliver(&frames);
        let kept = live::on_this_thread() - before;
        assert!(
            kept < text.cast_signed() / 4,
            "{kept} bytes stay of a reply with {text} bytes of text"
        );
    }

    #[test]
    fn a_held_request_keeps_no_link_once_its_connection_is_gone() {
        let mut core = Core::new();
        let reads = PreviewReads::default();
        let asked = [target(1)];
        reads.read(MAC, paired, &core.link, &asked, soon());
        assert_eq!(core.requests().len(), 1);

        // The connection goes, and with it every handle to its link but what the read holds. A
        // link no handle holds any more ends, and its request with it.
        drop(core);

        let mut again = Core::new();
        let link = again.link.clone();
        let next = std::thread::scope(|scope| {
            let read = scope.spawn(|| {
                let deadline = Instant::now() + Duration::from_secs(10);
                reads.read(MAC, paired, &link, &asked, deadline)
            });
            let sent = again.next_requests();
            assert_eq!(sent.len(), 1, "the next connection's read sends at once");
            again.answer(sent[0].0, &sent[0].1);
            read.join().unwrap()
        });
        assert_eq!(next, [not_started(1)]);
    }

    /// Each connection says why a Session ended only at the work version it selected: a Machine
    /// can go back to an older SpaceTerm, and then its next connection reads plain ends.
    #[test]
    fn an_ended_session_s_cause_comes_on_a_work_3_4_connection_and_none_before() {
        let reads = PreviewReads::default();
        let asked = [target(1)];
        let read_from = |mut core: Core, state: WindowState| {
            let link = core.link.clone();
            std::thread::scope(|scope| {
                let read = scope.spawn(|| {
                    let deadline = Instant::now() + Duration::from_secs(10);
                    reads.read(MAC, paired, &link, &asked, deadline)
                });
                let sent = core.next_requests();
                core.answer_with(sent[0].0, &sent[0].1, &state);
                read.join().unwrap()
            })
        };
        let ended = |cause| PanePreview {
            pane: hex(&[1; 32]),
            read: PreviewRead::Ended { cause },
        };
        let work_3_3 = ProtocolVersion { major: 3, minor: 3 };

        assert_eq!(
            read_from(
                Core::at(version::WORK),
                WindowState::EndedWithCause {
                    session: Some([9; 32]),
                    cause: Some(SessionEnd::Exited { code: 1 }),
                }
            ),
            [ended(Some(SessionEnded::Exited { code: 1 }))]
        );
        assert_eq!(
            read_from(
                Core::at(version::WORK),
                WindowState::EndedWithCause {
                    session: Some([9; 32]),
                    cause: None,
                }
            ),
            [ended(None)],
            "a Core that did not see why says so"
        );
        assert_eq!(
            read_from(
                Core::at(work_3_3),
                WindowState::Ended {
                    session: Some([9; 32])
                }
            ),
            [ended(None)],
            "a work 3.3 Core says only that it ended"
        );
    }

    /// A Machine on work 3.3 sends at most 32,768 cells of a Pane, and one on work 3.4 at most
    /// 73,728: a read asks each for no more, keeping the window's shape, so no card loses rows.
    #[test]
    fn a_read_asks_for_no_more_cells_than_its_connection_s_core_sends() {
        let asked_on = |work, columns, rows| {
            let mut core = Core::at(work);
            let target = Target {
                columns,
                rows,
                ..target(1)
            };
            PreviewReads::default().read(MAC, paired, &core.link, &[target], soon());
            let (_, sent) = core.requests().remove(0);
            (sent[0].columns, sent[0].rows)
        };
        let work_3_3 = ProtocolVersion { major: 3, minor: 3 };
        // A 1,280 by 1,600 point window at a tile's text.
        assert_eq!(asked_on(work_3_3, 344, 184), (240, 128));
        assert_eq!(asked_on(version::WORK, 344, 184), (344, 184));
        // A 1,400 by 1,600 point one, all of which fits on work 3.4.
        assert_eq!(asked_on(version::WORK, 376, 184), (376, 184));
        // A 1,800 by 1,600 point one, which does not.
        assert_eq!(asked_on(version::WORK, 480, 184), (432, 168));
        // A phone's fits either way.
        assert_eq!(asked_on(work_3_3, 112, 104), (112, 104));
    }

    /// A Core that answers before it records why a Session ended says why on a later read.
    #[test]
    fn a_cause_that_comes_on_a_later_read_of_one_connection_replaces_none() {
        let mut core = Core::new();
        let reads = PreviewReads::default();
        let asked = [target(1)];
        let link = core.link.clone();
        let mut read = |state: WindowState| {
            std::thread::scope(|scope| {
                let read = scope.spawn(|| {
                    let deadline = Instant::now() + Duration::from_secs(10);
                    reads.read(MAC, paired, &link, &asked, deadline)
                });
                let sent = core.next_requests();
                core.answer_with(sent[0].0, &sent[0].1, &state);
                read.join().unwrap()
            })
        };
        let ended = |cause| PanePreview {
            pane: hex(&[1; 32]),
            read: PreviewRead::Ended { cause },
        };
        assert_eq!(
            read(WindowState::EndedWithCause {
                session: Some([9; 32]),
                cause: None,
            }),
            [ended(None)]
        );
        assert_eq!(
            read(WindowState::EndedWithCause {
                session: Some([9; 32]),
                cause: Some(SessionEnd::Exited { code: 1 }),
            }),
            [ended(Some(SessionEnded::Exited { code: 1 }))]
        );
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

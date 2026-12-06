//! This device's reading of a Pane: its Scrollback Cache, how far back it shows, and where a
//! swipe goes. A swipe moves the view through history, which costs no round trip within cached
//! rows, unless the program asked for the wheel: then it goes to the program, as Desktop's wheel
//! does.
use super::draw::{self, TerminalScreen};
use spaceterm_protocol::pane::effects::Hyperlink;
use spaceterm_protocol::pane::{PresentationStyle, Wheel, WheelPhase};
use spaceterm_protocol::protocol::Page;
use spaceterm_protocol::protocol::screen::{Colors, Geometry, Modes};
use spaceterm_terminal_client::screen::DecodedScreen;
use spaceterm_terminal_client::scrollback::{self, PageRequest, Scrollback};
use spaceterm_terminal_client::snapshot::{PresentationGeneration, ScreenSnapshot, ScreenState};
use std::sync::Arc;

/// The most wheel steps one message carries: the Machine refuses more.
const MAX_WHEEL_STEPS: i32 = 100;

/// Where a swipe of the terminal is in its course.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SwipePhase {
    /// The finger came down and started moving.
    Began,
    Moved,
    /// The finger lifted.
    Ended,
    /// The view coasts on after the finger lifted.
    CoastBegan,
    Coasted,
    CoastEnded,
}

/// What a swipe came to.
pub(crate) enum Swiped {
    /// The view moved through history: present it again.
    Read,
    /// The program asked for the wheel: send it this.
    Program(Wheel),
    Nothing,
}

/// The last frame's state that drawing and the wheel need beyond its rows.
struct Frame {
    colors: Colors,
    modes: Modes,
    geometry: Geometry,
    /// The Machine's generation of the screen, which a wheel names.
    generation: u64,
}

#[derive(Default)]
pub(crate) struct Reading {
    scrollback: Scrollback<ScreenSnapshot<Hyperlink>>,
    frame: Option<Frame>,
    presented: PresentationGeneration,
}

impl Reading {
    /// Starts reading a channel of Session `session`. Rows already cached stay when it is the
    /// Session they came from.
    pub(crate) fn attach(&mut self, session: [u8; 32]) {
        self.scrollback.retain();
        self.scrollback.attach(session);
    }

    /// Takes a newly decoded frame.
    pub(crate) fn frame(&mut self, decoded: &DecodedScreen<Hyperlink>) {
        self.presented = self.presented.next();
        self.scrollback
            .screen(Arc::new(snapshot(decoded, self.presented)));
        self.frame = Some(Frame {
            colors: decoded.colors.clone(),
            modes: decoded.modes,
            geometry: decoded.geometry,
            generation: decoded.generation,
        });
    }

    /// A swipe of `rows`, positive toward older rows, with the finger at `at`, in cells from the
    /// grid's top-left.
    pub(crate) fn swipe(&mut self, rows: i32, phase: SwipePhase, at: (f32, f32)) -> Swiped {
        let Some(frame) = &self.frame else {
            return Swiped::Nothing;
        };
        let modes = frame.modes;
        // A program that reports the mouse takes the wheel; on the alternate screen, which has no
        // Scrollback, one that asked for alternate scrolling takes it as arrow keys.
        let program = modes.mouse_tracking || modes.alternate_screen && modes.alternate_scroll;
        if program {
            let (cell_width, cell_height) = frame.geometry.cell_pixels.unwrap_or((8, 16));
            let width = f32::from(frame.geometry.columns) * f32::from(cell_width);
            let height = f32::from(frame.geometry.rows) * f32::from(cell_height);
            return Swiped::Program(Wheel {
                screen_generation: frame.generation,
                horizontal_steps: 0,
                vertical_steps: rows.clamp(-MAX_WHEEL_STEPS, MAX_WHEEL_STEPS),
                phase: match phase {
                    SwipePhase::Began => WheelPhase::GestureStarted,
                    SwipePhase::Moved => WheelPhase::GestureChanged,
                    SwipePhase::Ended => WheelPhase::GestureEnded,
                    SwipePhase::CoastBegan => WheelPhase::MomentumStarted,
                    SwipePhase::Coasted => WheelPhase::MomentumChanged,
                    SwipePhase::CoastEnded => WheelPhase::MomentumEnded,
                },
                x: (at.0 * f32::from(cell_width)).clamp(0.0, (width - 1.0).max(0.0)),
                y: (at.1 * f32::from(cell_height)).clamp(0.0, (height - 1.0).max(0.0)),
                modifiers: 0,
                shift_selection: false,
            });
        }
        if self.scrollback.wheel(rows) {
            Swiped::Read
        } else {
            Swiped::Nothing
        }
    }

    /// Returns the view to the screen, as typing does. Whether it moved.
    pub(crate) fn follow(&mut self) -> bool {
        self.scrollback.input()
    }

    /// The pages of history the view needs now.
    pub(crate) fn requests(&mut self) -> Vec<PageRequest> {
        self.scrollback.requests()
    }

    /// Forgets requests the connection could not send, so they are asked for again.
    pub(crate) fn unsent(&mut self, requests: &[PageRequest]) {
        self.scrollback.unsent(requests);
    }

    /// Settles `request` with the Machine's page, or with none when it refused or never answered.
    pub(crate) fn page(&mut self, request: PageRequest, page: Option<Page>) {
        let columns = self
            .frame
            .as_ref()
            .map_or(0, |frame| frame.geometry.columns);
        let decoded = page
            .and_then(|page| scrollback::decode_page(request, page, columns, |_: &Hyperlink| None));
        self.scrollback.page(request, decoded);
    }

    /// The screen to draw: the view's rows, in `theme`.
    pub(crate) fn present(&mut self, theme: &PresentationStyle) -> Option<TerminalScreen> {
        let frame = self.frame.as_ref()?;
        self.presented = self.presented.next();
        let presented = self.scrollback.present(self.presented)?;
        Some(draw::draw(
            &presented.screen,
            &frame.colors,
            frame.modes.reversed,
            theme,
            presented.scrolled_rows > 0,
        ))
    }
}

/// `decoded` as the Scrollback reads it. Colors are resolved when the screen is drawn, from this
/// device's theme.
pub(crate) fn snapshot(
    decoded: &DecodedScreen<Hyperlink>,
    generation: PresentationGeneration,
) -> ScreenSnapshot<Hyperlink> {
    let mut state = ScreenState::default();
    decoded.apply_to_rows(&mut state, generation);
    ScreenSnapshot {
        state,
        cursor: decoded.cursor_snapshot([0; 3], [0; 3]),
        palette: Arc::new([[0; 3]; 256]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_protocol::protocol::screen::{Cursor, History, ScreenUpdate};
    use spaceterm_terminal_client::screen::ScreenDecoder;

    /// A reading of a 10x4 screen with 5000 rows of history above it, in `modes`.
    fn reading(modes: Modes) -> Reading {
        let update = ScreenUpdate {
            cursor: Cursor::default(),
            history: History {
                epoch: 1,
                oldest: 0,
                total: 5000,
            },
            geometry: Some(Geometry {
                columns: 10,
                rows: 4,
                cell_pixels: Some((8, 16)),
            }),
            modes: Some(modes),
            colors: Some(Colors {
                foreground: [0xff; 3],
                background: [0; 3],
                cursor: [0xff; 3],
                cursor_text: [0; 3],
                palette: vec![[0; 3]; 256],
                foreground_overridden: false,
                background_overridden: false,
                cursor_overridden: false,
                palette_overrides: [0; 4],
            }),
            generation: 7,
            ..ScreenUpdate::default()
        };
        update.validate().unwrap();
        let mut decoder: ScreenDecoder<Hyperlink> = ScreenDecoder::new();
        let mut reading = Reading::default();
        reading.attach([1; 32]);
        reading.frame(decoder.apply(1, None, update, |_| None).unwrap());
        reading
    }

    #[test]
    fn a_swipe_on_the_shell_reads_history_and_typing_returns_to_the_screen() {
        let mut reading = reading(Modes::default());
        // The rows just above the screen, asked for once attached.
        reading.requests();

        assert!(matches!(
            reading.swipe(3000, SwipePhase::Moved, (0.0, 0.0)),
            Swiped::Read
        ));
        // The rows the view moved to are asked for.
        assert!(!reading.requests().is_empty());
        assert!(reading.follow());
        assert!(!reading.follow());
    }

    #[test]
    fn a_program_that_reports_the_mouse_takes_the_swipe_as_the_wheel_where_the_finger_is() {
        let modes = Modes {
            mouse_tracking: true,
            ..Modes::default()
        };
        let mut reading = reading(modes);

        let Swiped::Program(wheel) = reading.swipe(250, SwipePhase::Began, (2.5, 1.0)) else {
            panic!("the swipe did not reach the program");
        };
        assert_eq!(
            (
                wheel.screen_generation,
                wheel.vertical_steps,
                wheel.x,
                wheel.y
            ),
            (7, 100, 20.0, 16.0)
        );
        assert!(matches!(wheel.phase, WheelPhase::GestureStarted));
    }

    #[test]
    fn the_alternate_screen_has_no_history_unless_the_program_scrolls_it() {
        let alternate = Modes {
            alternate_screen: true,
            ..Modes::default()
        };
        assert!(matches!(
            reading(alternate).swipe(3, SwipePhase::Moved, (0.0, 0.0)),
            Swiped::Nothing
        ));
        let scrolled = Modes {
            alternate_scroll: true,
            ..alternate
        };
        assert!(matches!(
            reading(scrolled).swipe(3, SwipePhase::Moved, (0.0, 0.0)),
            Swiped::Program(_)
        ));
    }
}

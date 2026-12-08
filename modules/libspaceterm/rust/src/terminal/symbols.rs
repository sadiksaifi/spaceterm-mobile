//! Box drawing, block elements, Braille, Powerline separators and sextants as shapes that fill
//! their cells, as SpaceTerm Desktop draws them: a font's glyphs for them stop short of a cell
//! stretched taller than the font, so borders would break between rows. Shapes lie on whole
//! pixels, so a cell's edges meet its neighbors' and a line runs on unbroken from cell to cell.
use spaceterm_terminal_client::render::{TerminalSymbol, terminal_symbol};

/// A point in pixels from the cell's top-left.
#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct SymbolPoint {
    pub x: f32,
    pub y: f32,
}

/// One shape of a symbol, in pixels from its cell's top-left, in the symbol's color.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum SymbolShape {
    /// Pixels filled at `alpha` of the color's own, 255 for all of it.
    Rect {
        x: u16,
        y: u16,
        width: u16,
        height: u16,
        alpha: u8,
    },
    /// A filled polygon.
    Polygon { points: Vec<SymbolPoint> },
    /// A line `thickness` thick through `points`, cut at the cell's edges.
    Stroke {
        points: Vec<SymbolPoint>,
        thickness: u16,
    },
}

/// The shapes that draw `text` filling a cell `width` by `height` pixels if it is one such
/// character, or `None` if it is not. `light` is a light line's thickness in pixels: a point or a
/// density-independent pixel. The same arguments always give the same shapes, so a platform may
/// keep them.
#[uniffi::export]
pub fn symbol_shapes(text: &str, width: u16, height: u16, light: u16) -> Option<Vec<SymbolShape>> {
    let symbol = terminal_symbol(text)?;
    let mut cell = Cell {
        width: width.max(1),
        height: height.max(1),
        light: light.max(1),
        shapes: Vec::new(),
    };
    match symbol {
        TerminalSymbol::BoxDrawing(character) => cell.box_drawing(character as u32),
        TerminalSymbol::BlockElement(character) => cell.block_element(character as u32),
        TerminalSymbol::Braille(pattern) => cell.braille(pattern),
        TerminalSymbol::Powerline(character) => cell.powerline(character as u32),
        TerminalSymbol::LegacySextant(index) => cell.sextant(index),
    }
    Some(cell.shapes)
}

struct Cell {
    width: u16,
    height: u16,
    light: u16,
    shapes: Vec<SymbolShape>,
}

fn point(x: f32, y: f32) -> SymbolPoint {
    SymbolPoint { x, y }
}

impl Cell {
    /// Fills pixels from `x`, `y`, cut at the cell's edges.
    fn rect(&mut self, x: u16, y: u16, width: u16, height: u16, alpha: u8) {
        let width = width.min(self.width.saturating_sub(x));
        let height = height.min(self.height.saturating_sub(y));
        if width == 0 || height == 0 {
            return;
        }
        self.shapes.push(SymbolShape::Rect {
            x,
            y,
            width,
            height,
            alpha,
        });
    }

    fn fill(&mut self, x: u16, y: u16, width: u16, height: u16) {
        self.rect(x, y, width, height, u8::MAX);
    }

    fn polygon(&mut self, points: Vec<SymbolPoint>) {
        self.shapes.push(SymbolShape::Polygon { points });
    }

    fn stroke(&mut self, points: Vec<SymbolPoint>) {
        let thickness = self.light;
        self.shapes.push(SymbolShape::Stroke { points, thickness });
    }

    fn box_drawing(&mut self, code: u32) {
        let light = self.light;
        match code {
            0x2504 | 0x2505 | 0x2508 | 0x2509 | 0x254c | 0x254d => {
                let count = dashes(code, 0x2505, 0x2509);
                self.horizontal_dashes(count, if code % 2 == 1 { light * 2 } else { light });
            }
            0x2506 | 0x2507 | 0x250a | 0x250b | 0x254e | 0x254f => {
                let count = dashes(code, 0x2507, 0x250b);
                self.vertical_dashes(count, if code % 2 == 1 { light * 2 } else { light });
            }
            0x2571 => self.diagonals(true, false),
            0x2572 => self.diagonals(false, true),
            0x2573 => self.diagonals(true, true),
            _ => {
                let encoded = BOX_LINES[(code - 0x2500) as usize];
                for direction in 0..4 {
                    self.line(direction, (encoded >> (direction * 2)) & 0x03);
                }
            }
        }
    }

    /// One arm of a line from the cell's middle: up, right, down or left for `direction` 0 to 3,
    /// light, heavy or double for `style` 1 to 3. An arm overlaps the middle, so arms meet
    /// without a notch.
    fn line(&mut self, direction: u8, style: u8) {
        if !(1..=3).contains(&style) {
            return;
        }
        let light = i32::from(self.light);
        let thickness = if style == 2 { light * 2 } else { light };
        let half = thickness / 2;
        let center_x = i32::from(self.width / 2);
        let center_y = i32::from(self.height / 2);
        let (width, height) = (i32::from(self.width), i32::from(self.height));
        // A double line is two light ones either side of the middle.
        for index in 0..(if style == 3 { 2 } else { 1 }) {
            let offset = match (style, index) {
                (3, 0) => -light * 2,
                (3, _) => light,
                _ => 0,
            };
            let (x, y, w, h) = match direction {
                0 => (
                    (center_x + offset - half).max(0),
                    0,
                    thickness,
                    height / 2 + light,
                ),
                1 => {
                    let x = (center_x - light).max(0);
                    (x, (center_y + offset - half).max(0), width - x, thickness)
                }
                2 => {
                    let y = (center_y - light).max(0);
                    ((center_x + offset - half).max(0), y, thickness, height - y)
                }
                _ => (
                    0,
                    (center_y + offset - half).max(0),
                    width / 2 + light,
                    thickness,
                ),
            };
            self.fill(pixels(x), pixels(y), pixels(w), pixels(h));
        }
    }

    fn horizontal_dashes(&mut self, count: u16, thickness: u16) {
        let gap = thickness.max(1);
        let segment = (self.width.saturating_sub(gap * (count - 1)) / count).max(1);
        let y = self.height.saturating_sub(thickness) / 2;
        for index in 0..count {
            let x = index * (segment + gap);
            let width = if index + 1 == count {
                self.width.saturating_sub(x)
            } else {
                segment
            };
            self.fill(x, y, width, thickness);
        }
    }

    fn vertical_dashes(&mut self, count: u16, thickness: u16) {
        let gap = thickness.max(1);
        let segment = (self.height.saturating_sub(gap * (count - 1)) / count).max(1);
        let x = self.width.saturating_sub(thickness) / 2;
        for index in 0..count {
            let y = index * (segment + gap);
            let height = if index + 1 == count {
                self.height.saturating_sub(y)
            } else {
                segment
            };
            self.fill(x, y, thickness, height);
        }
    }

    fn diagonals(&mut self, rising: bool, falling: bool) {
        let (w, h) = (f32::from(self.width), f32::from(self.height));
        if rising {
            self.stroke(vec![point(w, 0.0), point(0.0, h)]);
        }
        if falling {
            self.stroke(vec![point(0.0, 0.0), point(w, h)]);
        }
    }

    fn block_element(&mut self, code: u32) {
        let (width, height) = (self.width, self.height);
        let fraction = |total: u16, numerator: u32, denominator: u32| {
            ((u32::from(total) * numerator + denominator / 2) / denominator) as u16
        };
        match code {
            0x2580 => self.fill(0, 0, width, fraction(height, 1, 2)),
            0x2581..=0x2587 => {
                let filled = fraction(height, code - 0x2580, 8);
                self.fill(0, height - filled, width, filled);
            }
            0x2588 => self.fill(0, 0, width, height),
            0x2589..=0x258f => self.fill(0, 0, fraction(width, 0x2590 - code, 8), height),
            0x2590 => {
                let filled = fraction(width, 1, 2);
                self.fill(width - filled, 0, filled, height);
            }
            0x2591 => self.rect(0, 0, width, height, 64),
            0x2592 => self.rect(0, 0, width, height, 128),
            0x2593 => self.rect(0, 0, width, height, 192),
            0x2594 => self.fill(0, 0, width, fraction(height, 1, 8)),
            0x2595 => {
                let filled = fraction(width, 1, 8);
                self.fill(width - filled, 0, filled, height);
            }
            _ => {
                let mask = QUADRANTS[(code - 0x2596) as usize];
                let (middle_x, middle_y) = (width / 2, height / 2);
                if mask & 1 != 0 {
                    self.fill(0, 0, middle_x, middle_y);
                }
                if mask & 2 != 0 {
                    self.fill(middle_x, 0, width - middle_x, middle_y);
                }
                if mask & 4 != 0 {
                    self.fill(0, middle_y, middle_x, height - middle_y);
                }
                if mask & 8 != 0 {
                    self.fill(middle_x, middle_y, width - middle_x, height - middle_y);
                }
            }
        }
    }

    fn braille(&mut self, pattern: u8) {
        let dot = (self.width / 4).min(self.height / 8).max(1);
        for (bit, (column, row)) in BRAILLE_DOTS.into_iter().enumerate() {
            if pattern & (1 << bit) == 0 {
                continue;
            }
            let x = self.width * (column * 2 + 1) / 4;
            let y = self.height * (row * 2 + 1) / 8;
            self.fill(
                x.saturating_sub(dot / 2),
                y.saturating_sub(dot / 2),
                dot,
                dot,
            );
        }
    }

    fn powerline(&mut self, code: u32) {
        let (w, h) = (f32::from(self.width), f32::from(self.height));
        let (top_left, top_right) = (point(0.0, 0.0), point(w, 0.0));
        let (bottom_left, bottom_right) = (point(0.0, h), point(w, h));
        let (middle_left, middle_right) = (point(0.0, h / 2.0), point(w, h / 2.0));
        match code {
            0xe0b0 => self.polygon(vec![top_left, middle_right, bottom_left]),
            0xe0b1 | 0xe0b5 | 0xe0b7 => self.stroke(vec![top_left, middle_right, bottom_left]),
            0xe0b2 => self.polygon(vec![top_right, middle_left, bottom_right]),
            0xe0b3 => self.stroke(vec![top_right, middle_left, bottom_right]),
            0xe0b4 | 0xe0b6 => self.fill(0, 0, self.width, self.height),
            0xe0b8 => self.polygon(vec![top_left, bottom_right, bottom_left]),
            0xe0ba => self.polygon(vec![top_right, bottom_right, bottom_left]),
            0xe0bc => self.polygon(vec![top_left, top_right, bottom_left]),
            0xe0be => self.polygon(vec![top_left, top_right, bottom_right]),
            0xe0b9 | 0xe0bf => self.stroke(vec![top_left, bottom_right]),
            _ => self.stroke(vec![top_right, bottom_left]),
        }
    }

    /// Sextant `index` of U+1FB00 to U+1FB3B, which leave out the empty, half and full patterns.
    fn sextant(&mut self, index: u8) {
        let pattern = index + index / 0x14 + 1;
        let middle_x = self.width / 2;
        let (first, second) = (self.height / 3, self.height * 2 / 3);
        for row in 0..3 {
            let (y, end) = match row {
                0 => (0, first),
                1 => (first, second),
                _ => (second, self.height),
            };
            if pattern & (1 << (row * 2)) != 0 {
                self.fill(0, y, middle_x, end - y);
            }
            if pattern & (1 << (row * 2 + 1)) != 0 {
                self.fill(middle_x, y, self.width - middle_x, end - y);
            }
        }
    }
}

/// How many dashes a dashed line has: three up to `three`, four up to `four`, else two.
fn dashes(code: u32, three: u32, four: u32) -> u16 {
    if code <= three {
        3
    } else if code <= four {
        4
    } else {
        2
    }
}

fn pixels(value: i32) -> u16 {
    u16::try_from(value.max(0)).unwrap_or(u16::MAX)
}

/// The arms of each character from U+2500, two bits a direction from the lowest: up, right, down,
/// left, each none, light, heavy or double. The rounded corners draw as square ones, as on
/// Desktop.
const BOX_LINES: [u8; 128] = [
    0x44, 0x88, 0x11, 0x22, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x14, 0x18, 0x24, 0x28,
    0x50, 0x90, 0x60, 0xa0, 0x05, 0x09, 0x06, 0x0a, 0x41, 0x81, 0x42, 0x82, 0x15, 0x19, 0x16, 0x25,
    0x26, 0x1a, 0x29, 0x2a, 0x51, 0x91, 0x52, 0x61, 0x62, 0x92, 0xa1, 0xa2, 0x54, 0x94, 0x58, 0x98,
    0x64, 0xa4, 0x68, 0xa8, 0x45, 0x85, 0x49, 0x89, 0x46, 0x86, 0x4a, 0x8a, 0x55, 0x95, 0x59, 0x99,
    0x56, 0x65, 0x66, 0x96, 0x5a, 0xa5, 0x69, 0x9a, 0xa9, 0xa6, 0x6a, 0xaa, 0x00, 0x00, 0x00, 0x00,
    0xcc, 0x33, 0x1c, 0x34, 0x3c, 0xd0, 0x70, 0xf0, 0x0d, 0x07, 0x0f, 0xc1, 0x43, 0xc3, 0x1d, 0x37,
    0x3f, 0xd1, 0x73, 0xf3, 0xdc, 0x74, 0xfc, 0xcd, 0x47, 0xcf, 0xdd, 0x77, 0xff, 0x14, 0x50, 0x41,
    0x05, 0x00, 0x00, 0x00, 0x40, 0x01, 0x04, 0x10, 0x80, 0x02, 0x08, 0x20, 0x48, 0x21, 0x84, 0x12,
];

/// The quadrants of U+2596 to U+259F, a bit each: top left, top right, bottom left, bottom right.
const QUADRANTS: [u8; 10] = [
    0b0100, 0b1000, 0b0001, 0b1101, 0b1001, 0b0111, 0b1011, 0b0010, 0b0110, 0b1110,
];

/// Braille dots 1 to 8, in the order of a pattern's bits: their column and row in the cell.
const BRAILLE_DOTS: [(u16, u16); 8] = [
    (0, 0),
    (0, 1),
    (0, 2),
    (1, 0),
    (1, 1),
    (1, 2),
    (0, 3),
    (1, 3),
];

#[cfg(test)]
mod tests {
    use super::*;

    fn rects(text: &str, width: u16, height: u16, light: u16) -> Vec<(u16, u16, u16, u16)> {
        symbol_shapes(text, width, height, light)
            .unwrap()
            .into_iter()
            .map(|shape| match shape {
                SymbolShape::Rect {
                    x,
                    y,
                    width,
                    height,
                    ..
                } => (x, y, width, height),
                other => panic!("not a rect: {other:?}"),
            })
            .collect()
    }

    #[test]
    fn only_one_symbol_character_has_shapes() {
        for text in ["─", "█", "⣿", "\u{e0b0}", "\u{1fb00}"] {
            assert!(symbol_shapes(text, 20, 50, 3).is_some(), "{text:?}");
        }
        for text in ["", "a", "──", "─\u{fe0f}", "\u{e0c0}"] {
            assert!(symbol_shapes(text, 20, 50, 3).is_none(), "{text:?}");
        }
    }

    #[test]
    fn lines_reach_the_cell_edges_they_join_across() {
        // A horizontal line meets the cells beside it, and a vertical one the rows above and below.
        assert_eq!(rects("─", 20, 51, 3), [(7, 24, 13, 3), (0, 24, 13, 3)]);
        assert_eq!(rects("│", 20, 51, 3), [(9, 0, 3, 28), (9, 22, 3, 29)]);
        // A heavy line is twice a light one; a double line is two light ones either side.
        assert_eq!(rects("━", 20, 51, 3)[0], (7, 22, 13, 6));
        assert_eq!(rects("║", 20, 51, 3).len(), 4);
    }

    #[test]
    fn blocks_and_shades_fill_their_part_of_the_cell() {
        assert_eq!(rects("█", 20, 51, 3), [(0, 0, 20, 51)]);
        assert_eq!(rects("▀", 20, 51, 3), [(0, 0, 20, 26)]);
        assert_eq!(rects("▄", 20, 51, 3), [(0, 25, 20, 26)]);
        assert_eq!(
            symbol_shapes("░", 20, 51, 3).unwrap(),
            [SymbolShape::Rect {
                x: 0,
                y: 0,
                width: 20,
                height: 51,
                alpha: 64
            }]
        );
    }

    #[test]
    fn powerline_separators_span_the_whole_cell() {
        assert_eq!(
            symbol_shapes("\u{e0b0}", 20, 51, 3).unwrap(),
            [SymbolShape::Polygon {
                points: vec![point(0.0, 0.0), point(20.0, 25.5), point(0.0, 51.0)]
            }]
        );
        assert!(matches!(
            symbol_shapes("\u{e0b1}", 20, 51, 3).unwrap()[..],
            [SymbolShape::Stroke { thickness: 3, .. }]
        ));
    }
}

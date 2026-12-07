//! Images a program shows with the kitty graphics protocol. The Machine decodes each image and
//! sends where it is placed on its screen; this device fetches the pixels in chunks, one image at
//! a time, and draws each placement at its cells, in the layer its z-index picks, as Desktop does.
//!
//! Pixels stay while a placement shows them, within `BUDGET`. The Machine sends only placements
//! on its screen, so one that scrolls off the screen into history stays here where it was, and the
//! view finds it there, until its lines leave history, the screen changes between primary and
//! alternate, or the lines are numbered anew for another width. Desktop loses it there.
use spaceterm_protocol::pane::graphics::{CHUNK_BYTES, Chunk, Error, Image, ImageKey, Placement};
use spaceterm_protocol::protocol::screen::{Geometry, History};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard};

/// The most pixel bytes one terminal holds. A phone has less to spare than Desktop, whose
/// Machine holds up to 96 MiB a screen: an image that does not fit is not shown.
const BUDGET: usize = 64 * 1024 * 1024;
/// The chunks of an image asked for at once. The Machine answers a channel's requests in order,
/// and a transfer begins at offset 0, so later chunks may be asked for before it arrives.
const IN_FLIGHT: usize = 4;
/// The most placements kept in history, as many as the Machine sends for a screen.
const MAX_KEPT: usize = spaceterm_protocol::pane::graphics::MAX_PLACEMENTS;
/// The cell the Machine measures in when its grid gives none, as `Reading` assumes.
const FALLBACK_CELL: (u16, u16) = (8, 16);

/// One placement to draw. Its top-left corner is `offset_x` and `offset_y` from the top-left of
/// cell `column` of line `line`, and it is drawn `width` by `height`, all in the pixels of a cell
/// `cell_width` by `cell_height`, which the platform scales to the cells it draws. It shows the
/// part of image `image` from `source_x` and `source_y`, `source_width` by `source_height`, in
/// the image's own pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TerminalImage {
    /// Names its pixels to `PaneTerminal::image`.
    pub image: u64,
    pub layer: ImageLayer,
    pub line: i64,
    pub column: i32,
    pub offset_x: u32,
    pub offset_y: u32,
    pub width: u32,
    pub height: u32,
    pub cell_width: u16,
    pub cell_height: u16,
    pub source_x: u32,
    pub source_y: u32,
    pub source_width: u32,
    pub source_height: u32,
}

/// Where an image draws among a line's backgrounds and text, as the program's z-index puts it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum ImageLayer {
    /// Under the backgrounds of cells that have their own.
    BelowBackground,
    /// Over the backgrounds and under the text.
    BelowText,
    AboveText,
}

/// An image's pixels, four bytes each, red, green, blue and alpha, the colors premultiplied by
/// alpha, row after row. They are the terminal's own, shared rather than copied, and stay while
/// this lives, even once the terminal lets the image go.
#[derive(uniffi::Object)]
pub struct TerminalPicture(Arc<Picture>);

#[uniffi::export]
impl TerminalPicture {
    pub fn width(&self) -> u32 {
        self.0.width
    }

    pub fn height(&self) -> u32 {
        self.0.height
    }

    /// Where the pixels start in this process's memory: `width * height * 4` bytes, which never
    /// change or move while this lives.
    pub fn address(&self) -> u64 {
        self.0.rgba.as_ptr() as usize as u64
    }
}

/// The pixels of the images a terminal holds, by the number `TerminalImage::image` gives them.
/// The worker fills it; the platform reads it.
#[derive(Default)]
pub(crate) struct Library(Mutex<HashMap<u64, Arc<Picture>>>);

pub(crate) struct Picture {
    width: u32,
    height: u32,
    rgba: Box<[u8]>,
}

impl Library {
    pub(crate) fn picture(&self, image: u64) -> Option<Arc<TerminalPicture>> {
        let picture = self.lock().get(&image).cloned()?;
        Some(Arc::new(TerminalPicture(picture)))
    }

    pub(crate) fn clear(&self) {
        self.lock().clear();
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<u64, Arc<Picture>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// A chunk to ask the Machine for. Its answer goes to `Graphics::chunk` with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ChunkRequest {
    /// The transfer it belongs to: an answer to one that ended is dropped.
    transfer: u64,
    pub(crate) image: ImageKey,
    pub(crate) offset: usize,
}

/// One placement, at line `line`, in the cell `cell` the Machine measured it in.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Placed {
    line: i64,
    cell: (u16, u16),
    placement: Placement,
}

impl Placed {
    /// The line after its last.
    fn end(&self) -> i64 {
        let height =
            u64::from(self.placement.cell_offset_y) + u64::from(self.placement.destination_height);
        let rows = height.div_ceil(u64::from(self.cell.1.max(1)));
        self.line
            .saturating_add(i64::try_from(rows).unwrap_or(i64::MAX))
    }
}

struct Held {
    number: u64,
    width: u32,
    height: u32,
    bytes: usize,
}

struct Transfer {
    number: u64,
    image: Image,
    rgba: Vec<u8>,
    /// The next offset to ask for, the bytes received, and the chunks asked for and unanswered.
    next: usize,
    received: usize,
    asked: usize,
}

/// One terminal's images, placements and transfer, on the worker.
pub(crate) struct Graphics {
    library: Arc<Library>,
    /// The images the Machine's screen shows.
    images: Vec<Image>,
    /// The placements on the Machine's screen, and those that scrolled off it into history.
    shown: Vec<Placed>,
    kept: Vec<Placed>,
    held: HashMap<ImageKey, Held>,
    history: History,
    columns: u16,
    alternate: bool,
    transfer: Option<Transfer>,
    failed: HashMap<ImageKey, Error>,
    /// The image id fetched last, so images take turns as an animation keeps changing.
    last: Option<u32>,
    transfers: u64,
    pictures: u64,
}

impl Graphics {
    pub(crate) fn new(library: Arc<Library>) -> Self {
        Self {
            library,
            images: Vec::new(),
            shown: Vec::new(),
            kept: Vec::new(),
            held: HashMap::new(),
            history: History::default(),
            columns: 0,
            alternate: false,
            transfer: None,
            failed: HashMap::new(),
            last: None,
            transfers: 0,
            pictures: 0,
        }
    }

    /// Forgets every image and placement, as for a new lease, whose image keys mean other images.
    pub(crate) fn clear(&mut self) {
        self.images.clear();
        self.shown.clear();
        self.kept.clear();
        self.held.clear();
        self.transfer = None;
        self.failed.clear();
        self.last = None;
        self.library.clear();
    }

    /// Takes a frame's manifest, `None` when its screen shows no images or the Machine could not
    /// list them, with the frame's history and grid.
    pub(crate) fn frame(
        &mut self,
        manifest: Option<&spaceterm_protocol::pane::graphics::Snapshot>,
        history: History,
        geometry: Geometry,
        alternate: bool,
    ) {
        if alternate != self.alternate {
            // Each screen numbers its own images.
            self.clear();
        }
        let cell = geometry.cell_pixels.unwrap_or(FALLBACK_CELL);
        let total = i64::try_from(history.total).unwrap_or(i64::MAX);
        let shown: Vec<Placed> = manifest
            .map(|manifest| manifest.placements.as_slice())
            .unwrap_or_default()
            .iter()
            .map(|placement| Placed {
                line: total.saturating_add(i64::from(placement.viewport_row)),
                cell,
                // Its line says where it is, which stays as the screen scrolls.
                placement: Placement {
                    viewport_row: 0,
                    ..placement.clone()
                },
            })
            .collect();
        // A new epoch numbers the lines anew from the oldest the Machine holds. At the same width,
        // as when the keyboard changes the grid's height, each line is still the same line;
        // another width wraps them anew.
        let continuous = alternate == self.alternate
            && (history.epoch == self.history.epoch || geometry.columns == self.columns);
        if continuous && history.epoch != self.history.epoch {
            let shift = i64::try_from(history.oldest)
                .unwrap_or(i64::MAX)
                .saturating_sub(i64::try_from(self.history.oldest).unwrap_or(i64::MAX));
            for placed in self.kept.iter_mut().chain(&mut self.shown) {
                placed.line = placed.line.saturating_add(shift);
            }
        }
        if !continuous {
            self.kept.clear();
        } else if manifest.is_some() {
            // A placement that left the screen wholly above it scrolled into history. One that left
            // it otherwise was deleted. Its pixels may still be on their way: the Machine finishes
            // a transfer it began.
            let fetching = self.transfer.as_ref().map(|transfer| transfer.image.key);
            let scrolled: Vec<Placed> = self
                .shown
                .iter()
                .filter(|old| {
                    let image = old.placement.image;
                    old.end() <= total
                        && !shown.contains(old)
                        && (self.held.contains_key(&image) || fetching == Some(image))
                })
                .cloned()
                .collect();
            self.kept.extend(scrolled);
        }
        let oldest = i64::try_from(history.oldest).unwrap_or(i64::MAX);
        self.kept
            .retain(|kept| kept.end() > oldest && kept.end() <= total);
        if self.kept.len() > MAX_KEPT {
            self.kept.sort_by_key(|kept| kept.line);
            let excess = self.kept.len() - MAX_KEPT;
            self.kept.drain(..excess);
        }
        let images = manifest.map(|manifest| manifest.images.clone());
        if images.as_ref() != Some(&self.images) {
            // A new manifest may make room, or name an image anew.
            self.failed.retain(|key, error| {
                *error != Error::Capacity && images.iter().flatten().any(|image| image.key == *key)
            });
        }
        self.images = images.unwrap_or_default();
        self.shown = shown;
        self.history = history;
        self.columns = geometry.columns;
        self.alternate = alternate;
        if self.transfer.as_ref().is_some_and(|transfer| {
            let key = transfer.image.key;
            !self.images.contains(&transfer.image)
                && !self.kept.iter().any(|kept| kept.placement.image == key)
        }) {
            self.transfer = None;
        }
        self.prune();
    }

    /// The chunks to ask for now: of the image being fetched, or else of the next one the screen
    /// shows that this device does not hold.
    pub(crate) fn requests(&mut self) -> Vec<ChunkRequest> {
        if self.transfer.is_none() {
            self.start();
        }
        let Some(transfer) = &mut self.transfer else {
            return Vec::new();
        };
        let length = transfer.rgba.len();
        let mut requests = Vec::new();
        while transfer.asked < IN_FLIGHT && transfer.next < length {
            requests.push(ChunkRequest {
                transfer: transfer.number,
                image: transfer.image.key,
                offset: transfer.next,
            });
            transfer.next += CHUNK_BYTES;
            transfer.asked += 1;
        }
        requests
    }

    /// A request the connection could not send ends its transfer, which starts again later.
    pub(crate) fn unsent(&mut self, request: ChunkRequest) {
        if self
            .transfer
            .as_ref()
            .is_some_and(|transfer| transfer.number == request.transfer)
        {
            self.transfer = None;
        }
    }

    /// Takes the answer to `request`, `None` when the connection ended or the Machine refused it.
    /// Whether an image arrived whole, so the placements to draw changed.
    pub(crate) fn chunk(
        &mut self,
        request: ChunkRequest,
        answer: Option<Result<Chunk, Error>>,
    ) -> bool {
        let Some(transfer) = self
            .transfer
            .as_mut()
            .filter(|transfer| transfer.number == request.transfer)
        else {
            return false;
        };
        transfer.asked -= 1;
        let key = transfer.image.key;
        let length = transfer.rgba.len();
        let chunk = match answer {
            Some(Ok(chunk)) => chunk,
            Some(Err(error)) => return self.fail(key, error),
            // Refused, so asking again at once would only be refused again.
            None => return self.fail(key, Error::Missing),
        };
        let expected = CHUNK_BYTES.min(length.saturating_sub(request.offset));
        if chunk.image != key || chunk.offset != request.offset || chunk.bytes.len() != expected {
            return self.fail(key, Error::Malformed);
        }
        transfer.rgba[request.offset..request.offset + expected].copy_from_slice(&chunk.bytes);
        transfer.received += expected;
        if transfer.received < length {
            return false;
        }
        let Some(Transfer {
            image, mut rgba, ..
        }) = self.transfer.take()
        else {
            return false;
        };
        // Here rather than on the platform's main thread, which then draws them as they are.
        premultiply(&mut rgba);
        self.pictures += 1;
        let number = self.pictures;
        self.library.lock().insert(
            number,
            Arc::new(Picture {
                width: image.width,
                height: image.height,
                rgba: rgba.into_boxed_slice(),
            }),
        );
        self.held.insert(
            image.key,
            Held {
                number,
                width: image.width,
                height: image.height,
                bytes: length,
            },
        );
        self.prune();
        true
    }

    /// The placements on lines `first` through `last` whose pixels this device holds, in the order
    /// they draw within their layer.
    pub(crate) fn placements(&self, first: u64, last: u64) -> Vec<TerminalImage> {
        let first = i64::try_from(first).unwrap_or(i64::MAX);
        let last = i64::try_from(last).unwrap_or(i64::MAX);
        let mut placements: Vec<(i32, u32, TerminalImage)> = self
            .kept
            .iter()
            .chain(&self.shown)
            .filter(|placed| placed.line <= last && placed.end() > first)
            .filter_map(|placed| {
                let p = &placed.placement;
                let held = self.drawn(p.image)?;
                // A kept placement may name an older image than the one now held.
                let fits = p.source_x.saturating_add(p.source_width) <= held.width
                    && p.source_y.saturating_add(p.source_height) <= held.height;
                let drawable = fits
                    && p.source_width > 0
                    && p.source_height > 0
                    && p.destination_width > 0
                    && p.destination_height > 0;
                drawable.then(|| {
                    let image = TerminalImage {
                        image: held.number,
                        layer: layer(p.z),
                        line: placed.line,
                        column: p.viewport_col,
                        offset_x: p.cell_offset_x,
                        offset_y: p.cell_offset_y,
                        width: p.destination_width,
                        height: p.destination_height,
                        cell_width: placed.cell.0.max(1),
                        cell_height: placed.cell.1.max(1),
                        source_x: p.source_x,
                        source_y: p.source_y,
                        source_width: p.source_width,
                        source_height: p.source_height,
                    };
                    (p.z, p.image.image_id, image)
                })
            })
            .collect();
        placements.sort_by_key(|(z, id, _)| (*z, *id));
        placements.into_iter().map(|(_, _, image)| image).collect()
    }

    /// The image held for `key`: its own pixels, or while they are on their way, those of the
    /// same image's earlier version of the same size, as Desktop keeps an animation's last frame.
    fn drawn(&self, key: ImageKey) -> Option<&Held> {
        self.held.get(&key).or_else(|| {
            let image = self.images.iter().find(|image| image.key == key)?;
            self.held
                .iter()
                .filter(|(held, pixels)| {
                    held.image_id == key.image_id
                        && (pixels.width, pixels.height) == (image.width, image.height)
                })
                .max_by_key(|(held, _)| held.generation)
                .map(|(_, held)| held)
        })
    }

    /// Starts fetching the next image the screen shows that is neither held nor failed, if the
    /// budget has room for it once images only history shows make room.
    fn start(&mut self) {
        let Some(image) = self
            .images
            .iter()
            .filter(|image| !self.held.contains_key(&image.key))
            .filter(|image| !self.failed.contains_key(&image.key))
            .min_by_key(|image| {
                let turn = self.last.is_some_and(|last| image.key.image_id <= last);
                (turn, image.key.image_id)
            })
            .cloned()
        else {
            return;
        };
        self.last = Some(image.key.image_id);
        let Ok(length) = image.byte_len() else {
            self.failed.insert(image.key, Error::TooLarge);
            return;
        };
        if !self.make_room(image.key, length) {
            self.failed.insert(image.key, Error::Capacity);
            return;
        }
        let mut rgba = Vec::new();
        if rgba.try_reserve_exact(length).is_err() {
            self.failed.insert(image.key, Error::Capacity);
            return;
        }
        rgba.resize(length, 0);
        self.transfers += 1;
        self.transfer = Some(Transfer {
            number: self.transfers,
            image,
            rgba,
            next: 0,
            received: 0,
            asked: 0,
        });
    }

    /// Frees room for `length` more bytes of `key`, dropping the placements kept in history from
    /// the oldest line on, and their images, then the earlier version of `key` that only stands in
    /// for it until it arrives. Whether there is room. History cannot fetch its images again, so
    /// nothing goes unless enough can.
    fn make_room(&mut self, key: ImageKey, length: usize) -> bool {
        if self.unfreeable(key).saturating_add(length) > BUDGET {
            return false;
        }
        self.kept.sort_by_key(|kept| kept.line);
        while self.bytes().saturating_add(length) > BUDGET && !self.kept.is_empty() {
            let oldest = self.kept.remove(0);
            self.kept
                .retain(|kept| kept.placement.image != oldest.placement.image);
            self.prune();
        }
        if self.bytes().saturating_add(length) > BUDGET {
            let stand_ins: Vec<ImageKey> = self
                .held
                .keys()
                .filter(|held| {
                    held.image_id == key.image_id
                        && !self.images.iter().any(|image| image.key == **held)
                        && !self.kept.iter().any(|kept| kept.placement.image == **held)
                })
                .copied()
                .collect();
            let mut library = self.library.lock();
            for held in stand_ins {
                if let Some(held) = self.held.remove(&held) {
                    library.remove(&held.number);
                }
            }
        }
        self.bytes().saturating_add(length) <= BUDGET
    }

    /// The bytes making room for `key` cannot free: the images the screen shows, other than the
    /// earlier versions of `key` that stand in for it.
    fn unfreeable(&self, key: ImageKey) -> usize {
        let standing: HashSet<u64> = self
            .images
            .iter()
            .filter_map(|image| self.drawn(image.key))
            .map(|held| held.number)
            .collect();
        self.held
            .iter()
            .filter(|(held, pixels)| {
                let stand_in = held.image_id == key.image_id
                    && !self.images.iter().any(|image| image.key == **held);
                standing.contains(&pixels.number) && !stand_in
            })
            .map(|(_, pixels)| pixels.bytes)
            .sum()
    }

    fn bytes(&self) -> usize {
        self.held.values().map(|held| held.bytes).sum::<usize>()
            + self
                .transfer
                .as_ref()
                .map_or(0, |transfer| transfer.rgba.len())
    }

    fn fail(&mut self, key: ImageKey, error: Error) -> bool {
        self.failed.insert(key, error);
        self.transfer = None;
        // History has no other way to get them.
        self.kept.retain(|kept| kept.placement.image != key);
        false
    }

    /// Drops the pixels no placement draws: neither one kept in history nor an image the screen
    /// shows, unless it stands in for that image's next version.
    fn prune(&mut self) {
        let kept: HashSet<ImageKey> = self.kept.iter().map(|kept| kept.placement.image).collect();
        let standing: HashSet<u64> = self
            .images
            .iter()
            .filter_map(|image| self.drawn(image.key))
            .map(|held| held.number)
            .collect();
        let mut dropped = Vec::new();
        self.held.retain(|key, held| {
            let keep = kept.contains(key) || standing.contains(&held.number);
            if !keep {
                dropped.push(held.number);
            }
            keep
        });
        if !dropped.is_empty() {
            let mut library = self.library.lock();
            for number in dropped {
                library.remove(&number);
            }
        }
    }
}

/// Multiplies each pixel's colors by its alpha, as a program sends them straight.
fn premultiply(rgba: &mut [u8]) {
    for pixel in rgba.as_chunks_mut::<4>().0 {
        let alpha = u16::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
}

/// The layer of z-index `z`, at Desktop's thresholds, which are the protocol's.
fn layer(z: i32) -> ImageLayer {
    if z < i32::MIN / 2 {
        ImageLayer::BelowBackground
    } else if z < 0 {
        ImageLayer::BelowText
    } else {
        ImageLayer::AboveText
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use spaceterm_protocol::pane::graphics::Snapshot;

    const CELL: (u16, u16) = (10, 20);

    fn key(image_id: u32, generation: u64) -> ImageKey {
        ImageKey {
            image_id,
            generation,
        }
    }

    fn image(key: ImageKey, width: u32, height: u32) -> Image {
        Image { key, width, height }
    }

    /// `image` placed at `row` of the screen, covering `rows` rows of `CELL`.
    fn placement(image: &Image, row: i32, rows: u32) -> Placement {
        Placement {
            image: image.key,
            placement_id: 1,
            z: 0,
            viewport_col: 2,
            viewport_row: row,
            cell_offset_x: 0,
            cell_offset_y: 0,
            source_x: 0,
            source_y: 0,
            source_width: image.width,
            source_height: image.height,
            destination_width: 40,
            destination_height: u32::from(CELL.1) * rows,
            unicode_placeholder: false,
        }
    }

    fn manifest(images: Vec<Image>, placements: Vec<Placement>) -> Snapshot {
        Snapshot {
            generation: 1,
            placement_generation: 1,
            images,
            placements,
        }
    }

    fn history(epoch: u64, oldest: u64, total: u64) -> History {
        History {
            epoch,
            oldest,
            total,
        }
    }

    fn grid(columns: u16) -> Geometry {
        Geometry {
            columns,
            rows: 24,
            cell_pixels: Some(CELL),
        }
    }

    /// Answers every chunk `graphics` asks for with bytes of `fill`, until it asks for no more.
    fn fetch(graphics: &mut Graphics, fill: u8) {
        loop {
            let requests = graphics.requests();
            if requests.is_empty() {
                return;
            }
            for request in requests {
                let length = graphics.transfer.as_ref().unwrap().rgba.len();
                let bytes = vec![fill; CHUNK_BYTES.min(length - request.offset)];
                let chunk = Chunk {
                    image: request.image,
                    offset: request.offset,
                    bytes,
                };
                graphics.chunk(request, Some(Ok(chunk)));
            }
        }
    }

    fn lines(graphics: &Graphics) -> Vec<(i64, u64)> {
        graphics
            .placements(0, 10_000)
            .iter()
            .map(|placed| (placed.line, placed.image))
            .collect()
    }

    #[test]
    fn an_image_arrives_in_chunks_and_draws_at_its_line_once_whole() {
        let library = Arc::new(Library::default());
        let mut graphics = Graphics::new(Arc::clone(&library));
        // Five chunks and a bit.
        let big = image(key(1, 1), 512, 700);
        let shown = manifest(vec![big.clone()], vec![placement(&big, 3, 2)]);
        graphics.frame(Some(&shown), history(1, 0, 100), grid(80), false);
        assert!(graphics.placements(0, 200).is_empty());
        let first = graphics.requests();
        let offsets: Vec<_> = first.iter().map(|request| request.offset).collect();
        assert_eq!(offsets, [0, CHUNK_BYTES, 2 * CHUNK_BYTES, 3 * CHUNK_BYTES]);
        // Nothing more is asked for until an answer comes.
        assert!(graphics.requests().is_empty());
        for request in first {
            let bytes = vec![0x80; CHUNK_BYTES];
            let chunk = Chunk {
                image: request.image,
                offset: request.offset,
                bytes,
            };
            assert!(!graphics.chunk(request, Some(Ok(chunk))));
        }
        let rest = graphics.requests();
        assert_eq!(rest.len(), 2);
        let mut whole = false;
        for request in rest {
            let length = big.byte_len().unwrap() - request.offset;
            let chunk = Chunk {
                image: request.image,
                offset: request.offset,
                bytes: vec![0x80; CHUNK_BYTES.min(length)],
            };
            whole = graphics.chunk(request, Some(Ok(chunk)));
        }
        assert!(whole);
        let drawn = graphics.placements(103, 103);
        assert_eq!(drawn.len(), 1);
        assert_eq!((drawn[0].line, drawn[0].column), (103, 2));
        let picture = library.picture(drawn[0].image).unwrap();
        assert_eq!((picture.width(), picture.height()), (512, 700));
        // Half alpha halves the colors.
        assert!(
            picture
                .0
                .rgba
                .chunks(4)
                .all(|pixel| pixel == [64, 64, 64, 0x80])
        );
        // Lines it does not reach have no images.
        assert!(graphics.placements(105, 120).is_empty());
        assert!(graphics.placements(0, 102).is_empty());
    }

    #[test]
    fn a_chunk_that_does_not_match_its_request_fails_the_image_until_the_screen_changes() {
        let mut graphics = Graphics::new(Arc::default());
        let small = image(key(1, 1), 2, 2);
        let shown = manifest(vec![small.clone()], vec![placement(&small, 0, 1)]);
        graphics.frame(Some(&shown), history(1, 0, 0), grid(80), false);
        let request = graphics.requests()[0];
        let chunk = Chunk {
            image: request.image,
            offset: 0,
            bytes: vec![0; 3],
        };
        assert!(!graphics.chunk(request, Some(Ok(chunk))));
        assert!(graphics.requests().is_empty());
        // The image is asked for again once the Machine names it anew.
        let next = image(key(1, 2), 2, 2);
        let shown = manifest(vec![next.clone()], vec![placement(&next, 0, 1)]);
        graphics.frame(Some(&shown), history(1, 0, 0), grid(80), false);
        assert_eq!(graphics.requests()[0].image, next.key);
    }

    #[test]
    fn an_image_that_scrolls_into_history_stays_at_its_line_and_a_deleted_one_goes() {
        let library = Arc::new(Library::default());
        let mut graphics = Graphics::new(Arc::clone(&library));
        let (a, b) = (image(key(1, 1), 4, 4), image(key(2, 1), 4, 4));
        let both = manifest(
            vec![a.clone(), b.clone()],
            vec![placement(&a, 0, 6), placement(&b, 10, 2)],
        );
        graphics.frame(Some(&both), history(1, 0, 50), grid(80), false);
        fetch(&mut graphics, 1);
        let numbers: Vec<_> = lines(&graphics);
        assert_eq!(
            numbers.iter().map(|(line, _)| *line).collect::<Vec<_>>(),
            [50, 60]
        );
        // Five rows scroll: `a` is partly above the screen, and still on it.
        let scrolled = manifest(
            vec![a.clone(), b.clone()],
            vec![placement(&a, -5, 6), placement(&b, 5, 2)],
        );
        graphics.frame(Some(&scrolled), history(1, 0, 55), grid(80), false);
        // `a` leaves the screen wholly above it, and `b` goes from the middle of it.
        graphics.frame(
            Some(&manifest(vec![], vec![])),
            history(1, 0, 60),
            grid(80),
            false,
        );
        assert_eq!(lines(&graphics), [(50, numbers[0].1)]);
        assert!(library.picture(numbers[0].1).is_some());
        assert!(library.picture(numbers[1].1).is_none());
        // The oldest lines leave history, and the keyboard goes down: the new epoch numbers the
        // lines from the oldest one left, which at the same width are the same lines.
        let empty = manifest(vec![], vec![]);
        graphics.frame(Some(&empty), history(1, 20, 60), grid(80), false);
        graphics.frame(Some(&empty), history(2, 0, 40), grid(80), false);
        assert_eq!(lines(&graphics), [(30, numbers[0].1)]);
        // Clearing history takes it.
        graphics.frame(Some(&empty), history(2, 40, 40), grid(80), false);
        assert!(lines(&graphics).is_empty());
        assert!(library.picture(numbers[0].1).is_none());
    }

    #[test]
    fn an_image_that_scrolls_off_before_its_pixels_arrive_shows_in_history_once_they_do() {
        let mut graphics = Graphics::new(Arc::default());
        let a = image(key(1, 1), 4, 4);
        graphics.frame(
            Some(&manifest(vec![a.clone()], vec![placement(&a, 0, 1)])),
            history(1, 0, 0),
            grid(80),
            false,
        );
        let requests = graphics.requests();
        let empty = manifest(vec![], vec![]);
        graphics.frame(Some(&empty), history(1, 0, 40), grid(80), false);
        assert!(lines(&graphics).is_empty());
        let chunk = Chunk {
            image: a.key,
            offset: 0,
            bytes: vec![1; 64],
        };
        assert!(graphics.chunk(requests[0], Some(Ok(chunk))));
        assert_eq!(lines(&graphics).len(), 1);
        assert_eq!(lines(&graphics)[0].0, 0);
    }

    #[test]
    fn history_loses_its_images_when_the_lines_wrap_anew_or_the_screen_changes() {
        let mut graphics = Graphics::new(Arc::default());
        let a = image(key(1, 1), 4, 4);
        graphics.frame(
            Some(&manifest(vec![a.clone()], vec![placement(&a, 0, 1)])),
            history(1, 0, 10),
            grid(80),
            false,
        );
        fetch(&mut graphics, 1);
        graphics.frame(
            Some(&manifest(vec![], vec![])),
            history(1, 0, 20),
            grid(80),
            false,
        );
        assert_eq!(lines(&graphics).len(), 1);
        graphics.frame(
            Some(&manifest(vec![], vec![])),
            history(2, 0, 30),
            grid(60),
            false,
        );
        assert!(lines(&graphics).is_empty());

        graphics.frame(
            Some(&manifest(vec![a.clone()], vec![placement(&a, 0, 1)])),
            history(2, 0, 30),
            grid(60),
            false,
        );
        fetch(&mut graphics, 1);
        graphics.frame(
            Some(&manifest(vec![], vec![])),
            history(2, 0, 40),
            grid(60),
            false,
        );
        assert_eq!(lines(&graphics).len(), 1);
        graphics.frame(
            Some(&manifest(vec![], vec![])),
            history(2, 0, 40),
            grid(60),
            true,
        );
        assert!(lines(&graphics).is_empty());
    }

    #[test]
    fn history_gives_up_its_images_from_the_oldest_line_to_make_room_for_the_screens() {
        let library = Arc::new(Library::default());
        let mut graphics = Graphics::new(Arc::clone(&library));
        // A quarter of the budget each.
        let side = 2048;
        let mut total = 0;
        let mut kept = Vec::new();
        for id in 1..=4 {
            let next = image(key(id, 1), side, side);
            graphics.frame(
                Some(&manifest(vec![next.clone()], vec![placement(&next, 0, 1)])),
                history(1, 0, total),
                grid(80),
                false,
            );
            fetch(&mut graphics, 1);
            kept.push(graphics.placements(total, total)[0].image);
            total += 10;
        }
        graphics.frame(
            Some(&manifest(vec![], vec![])),
            history(1, 0, total),
            grid(80),
            false,
        );
        assert_eq!(lines(&graphics).len(), 4);
        assert_eq!(graphics.bytes(), BUDGET);
        let fifth = image(key(5, 1), side, side);
        graphics.frame(
            Some(&manifest(
                vec![fifth.clone()],
                vec![placement(&fifth, 0, 1)],
            )),
            history(1, 0, total),
            grid(80),
            false,
        );
        fetch(&mut graphics, 1);
        assert!(library.picture(kept[0]).is_none());
        assert!(
            kept[1..]
                .iter()
                .all(|number| library.picture(*number).is_some())
        );
        assert_eq!(
            lines(&graphics)
                .iter()
                .map(|(line, _)| *line)
                .collect::<Vec<_>>(),
            [10, 20, 30, 40]
        );
        assert!(graphics.bytes() <= BUDGET);
        // An image larger than the whole budget is not fetched.
        let huge = image(key(6, 1), 4097, 4096);
        graphics.frame(
            Some(&manifest(vec![huge.clone()], vec![placement(&huge, 0, 1)])),
            history(1, 0, total),
            grid(80),
            false,
        );
        assert!(graphics.requests().is_empty());
    }

    #[test]
    fn history_keeps_its_images_when_giving_them_up_would_not_make_room() {
        let library = Arc::new(Library::default());
        let mut graphics = Graphics::new(Arc::clone(&library));
        // 4 MiB scrolls into history.
        let old = image(key(1, 1), 1024, 1024);
        graphics.frame(
            Some(&manifest(vec![old.clone()], vec![placement(&old, 0, 1)])),
            history(1, 0, 0),
            grid(80),
            false,
        );
        fetch(&mut graphics, 1);
        // Three images of 20 MiB each fill the rest of the budget.
        let shown: Vec<Image> = (2..=4).map(|id| image(key(id, 1), 2560, 2048)).collect();
        let placements: Vec<Placement> = shown
            .iter()
            .enumerate()
            .map(|(row, image)| placement(image, row as i32 * 2, 1))
            .collect();
        graphics.frame(
            Some(&manifest(shown.clone(), placements.clone())),
            history(1, 0, 10),
            grid(80),
            false,
        );
        fetch(&mut graphics, 1);
        assert_eq!(graphics.bytes(), BUDGET);
        // An 8 MiB image could not fit even with history empty.
        let large = image(key(5, 1), 2048, 1024);
        let mut images = shown;
        images.push(large.clone());
        let mut placements = placements;
        placements.push(placement(&large, 8, 1));
        graphics.frame(
            Some(&manifest(images, placements)),
            history(1, 0, 10),
            grid(80),
            false,
        );
        assert!(graphics.requests().is_empty());
        assert_eq!(graphics.failed.get(&large.key), Some(&Error::Capacity));
        assert_eq!(graphics.placements(0, 0).len(), 1);
        assert_eq!(graphics.bytes(), BUDGET);
    }

    #[test]
    fn an_images_last_version_draws_until_the_next_arrives() {
        let library = Arc::new(Library::default());
        let mut graphics = Graphics::new(Arc::clone(&library));
        let first = image(key(1, 1), 4, 4);
        graphics.frame(
            Some(&manifest(
                vec![first.clone()],
                vec![placement(&first, 0, 1)],
            )),
            history(1, 0, 0),
            grid(80),
            false,
        );
        fetch(&mut graphics, 1);
        let old = graphics.placements(0, 0)[0].image;
        let second = image(key(1, 2), 4, 4);
        graphics.frame(
            Some(&manifest(
                vec![second.clone()],
                vec![placement(&second, 0, 1)],
            )),
            history(1, 0, 0),
            grid(80),
            false,
        );
        assert_eq!(graphics.placements(0, 0)[0].image, old);
        fetch(&mut graphics, 2);
        let new = graphics.placements(0, 0)[0].image;
        assert_ne!(new, old);
        assert!(library.picture(old).is_none());
        assert_eq!(library.picture(new).unwrap().0.rgba[3], 2);
    }

    #[test]
    fn an_images_next_version_takes_the_room_of_the_last_when_the_budget_is_full() {
        let library = Arc::new(Library::default());
        let mut graphics = Graphics::new(Arc::clone(&library));
        // Three images of 20 MiB each fill most of the budget.
        let (width, height) = (2560, 2048);
        let shown: Vec<Image> = (1..=3).map(|id| image(key(id, 1), width, height)).collect();
        let placements = shown
            .iter()
            .enumerate()
            .map(|(row, image)| placement(image, row as i32 * 2, 1))
            .collect();
        graphics.frame(
            Some(&manifest(shown.clone(), placements)),
            history(1, 0, 0),
            grid(80),
            false,
        );
        fetch(&mut graphics, 1);
        assert_eq!(graphics.placements(0, 10).len(), 3);
        let old = graphics.placements(0, 0)[0].image;
        // The first image changes to a version of the same size.
        let next = image(key(1, 2), width, height);
        let changed = vec![next.clone(), shown[1].clone(), shown[2].clone()];
        let placements = changed
            .iter()
            .enumerate()
            .map(|(row, image)| placement(image, row as i32 * 2, 1))
            .collect();
        graphics.frame(
            Some(&manifest(changed, placements)),
            history(1, 0, 0),
            grid(80),
            false,
        );
        fetch(&mut graphics, 2);
        let drawn = graphics.placements(0, 0);
        assert_eq!(drawn.len(), 1);
        assert_ne!(drawn[0].image, old);
        assert!(library.picture(old).is_none());
        assert_eq!(graphics.placements(0, 10).len(), 3);
        assert!(graphics.bytes() <= BUDGET);
    }

    #[test]
    fn z_index_puts_an_image_under_the_backgrounds_under_the_text_or_over_it() {
        assert_eq!(layer(i32::MIN), ImageLayer::BelowBackground);
        assert_eq!(layer(i32::MIN / 2), ImageLayer::BelowText);
        assert_eq!(layer(-1), ImageLayer::BelowText);
        assert_eq!(layer(0), ImageLayer::AboveText);
    }
}

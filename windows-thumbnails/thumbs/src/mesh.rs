/// Triangle soup ready for rendering: three positions per triangle.
pub struct Mesh {
    pub pos: Vec<[f32; 3]>,
    /// One sRGB colour per triangle, or empty when the whole mesh uses the default grey.
    pub rgb: Vec<[u8; 3]>,
    /// The file's up axis is +Z (3D printing / CAD); otherwise +Y.
    pub z_up: bool,
}

/// The viewer's default part colour (#cccccc).
pub const DEFAULT_RGB: [u8; 3] = [0xcc, 0xcc, 0xcc];

impl Mesh {
    pub fn new(z_up: bool) -> Self {
        Mesh { pos: Vec::new(), rgb: Vec::new(), z_up }
    }

    pub fn triangles(&self) -> usize {
        self.pos.len() / 3
    }

    #[inline]
    pub fn tri(&mut self, a: [f32; 3], b: [f32; 3], c: [f32; 3]) {
        self.pos.extend_from_slice(&[a, b, c]);
        if !self.rgb.is_empty() {
            self.rgb.push(DEFAULT_RGB);
        }
    }

    #[inline]
    pub fn tri_rgb(&mut self, a: [f32; 3], b: [f32; 3], c: [f32; 3], rgb: Option<[u8; 3]>) {
        match rgb {
            None => self.tri(a, b, c),
            Some(col) => {
                if self.rgb.len() < self.triangles() {
                    self.rgb.resize(self.triangles(), DEFAULT_RGB);
                }
                self.pos.extend_from_slice(&[a, b, c]);
                self.rgb.push(col);
            }
        }
    }
}

/// Parses an ASCII float/int token without allocating.
#[inline]
pub fn parse_f32(tok: &[u8]) -> Option<f32> {
    std::str::from_utf8(tok).ok()?.parse().ok()
}

/// Splits text into whitespace-separated tokens.
pub struct Tokens<'a> {
    d: &'a [u8],
    i: usize,
}

impl<'a> Tokens<'a> {
    pub fn new(d: &'a [u8]) -> Self {
        Tokens { d, i: 0 }
    }
}

impl<'a> Iterator for Tokens<'a> {
    type Item = &'a [u8];
    #[inline]
    fn next(&mut self) -> Option<&'a [u8]> {
        let d = self.d;
        let mut i = self.i;
        while i < d.len() && d[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= d.len() {
            self.i = i;
            return None;
        }
        let s = i;
        while i < d.len() && !d[i].is_ascii_whitespace() {
            i += 1;
        }
        self.i = i;
        Some(&d[s..i])
    }
}

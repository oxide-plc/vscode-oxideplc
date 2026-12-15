use oxideplc as plc;

#[plc::function_block]
pub struct Gate {
    running: bool,
}
impl Gate {
    pub const fn new() -> Self {
        Self { running: false }
    }
    #[plc::cycle]
    pub fn update(&mut self, enabled: bool, permit: bool) -> bool {
        self.running = enabled && permit;
        self.running
    }
}
#[plc::data_block]
pub const FIRST: Gate = Gate::new();
#[plc::data_block]
pub const SECOND: Gate = Gate::new();

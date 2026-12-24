//! Systeme, für die Rostfrei keinen Schlüsselspeicher kennt

use crate::{Problem, Secret};

pub async fn store(_secret: &Secret, _ask: bool) -> Result<String, Problem> {
    Err(Problem::Unsupported)
}

pub async fn fetch(_place: &str, _ask: bool) -> Result<Secret, Problem> {
    Err(Problem::Unsupported)
}

pub async fn forget(_place: &str) {}

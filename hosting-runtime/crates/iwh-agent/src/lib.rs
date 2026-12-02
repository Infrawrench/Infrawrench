//! The host agent of the hosting runtime. See the workspace README for the
//! design; each module's header says what it owns.

pub mod auth;
pub mod billing;
pub mod config;
pub mod control;
pub mod egress;
pub mod fleet;
pub mod guestlink;
pub mod host;
pub mod http;
pub mod image;
pub mod ingest;
pub mod lifecycle;
pub mod network;
pub mod proxy;
pub mod reaper;
pub mod scaling;
pub mod store;
pub mod time;

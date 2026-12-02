//! Wire types of the hosting runtime.
//!
//! - [`control`]: the fleet control API the control plane calls
//!   (`HOSTING_FLEET_URL`), field for field as the TypeScript side sends it.
//! - [`ingest`]: what the host agent posts to `/api/hosting-ingest`, the
//!   `instances[]` and `logs[]` halves of `HostingIngestBatch`
//!   (`app/packages/api-contract/src/domains/hosting.ts`).
//! - [`guest`]: the conversation between the host agent and the guest agent
//!   inside each virtual machine, over virtio-vsock.
//!
//! JSON field names are camelCase on the first two because the other end is
//! TypeScript; the golden fixtures in `tests/fixtures` pin them.

pub mod control;
pub mod guest;
pub mod ingest;

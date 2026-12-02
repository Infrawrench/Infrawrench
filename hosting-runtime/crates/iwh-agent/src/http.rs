//! Outbound HTTP for the agent: other sites' agents and the control plane's
//! ingest endpoint. Behind a trait so tests never reach a network.

use std::time::Duration;

/// A response: status and body (at most 10 MiB, ureq's default limit).
pub type Reply = (u16, Vec<u8>);

pub trait HttpClient: Send + Sync {
    /// Send one request. A non-2xx status is a reply, not an error; an
    /// error is a request that got no reply at all.
    fn send(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<Vec<u8>>,
    ) -> Result<Reply, String>;
}

pub struct UreqClient {
    agent: ureq::Agent,
}

impl UreqClient {
    pub fn new(timeout: Duration) -> Self {
        // https://docs.rs/ureq/3.1.0/ureq/config/struct.ConfigBuilder.html
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(timeout))
            .timeout_connect(Some(Duration::from_secs(10)))
            .http_status_as_error(false)
            // A peer or the ingest endpoint never redirects; following one
            // would send the bearer somewhere else.
            .max_redirects(0)
            .build()
            .into();
        Self { agent }
    }
}

impl HttpClient for UreqClient {
    fn send(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<Vec<u8>>,
    ) -> Result<Reply, String> {
        let mut builder = ureq::http::Request::builder().method(method).uri(url);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = match body {
            // `Agent::run` sends a body whatever the method, which a
            // `DELETE` with `drainSeconds` needs.
            Some(bytes) => {
                let request = builder
                    .header("content-type", "application/json")
                    .body(bytes)
                    .map_err(|e| e.to_string())?;
                self.agent.run(request)
            }
            None => {
                let request = builder.body(()).map_err(|e| e.to_string())?;
                self.agent.run(request)
            }
        }
        .map_err(|e| e.to_string())?;
        let status = response.status().as_u16();
        let body = response
            .into_body()
            .read_to_vec()
            .map_err(|e| e.to_string())?;
        Ok((status, body))
    }
}

#[cfg(test)]
pub(crate) mod fake {
    use std::sync::Mutex;

    use super::*;

    /// A recorded request: method, URL, headers, body.
    pub type Sent = (String, String, Vec<(String, String)>, Option<Vec<u8>>);

    /// Answers from a closure and records every request.
    pub struct FakeHttp {
        pub sent: Mutex<Vec<Sent>>,
        #[allow(clippy::type_complexity)]
        answer: Box<dyn Fn(&str, &str, Option<&[u8]>) -> Result<Reply, String> + Send + Sync>,
    }

    impl FakeHttp {
        pub fn new(
            answer: impl Fn(&str, &str, Option<&[u8]>) -> Result<Reply, String> + Send + Sync + 'static,
        ) -> Self {
            Self {
                sent: Mutex::new(Vec::new()),
                answer: Box::new(answer),
            }
        }

        pub fn sent(&self) -> Vec<Sent> {
            self.sent.lock().unwrap().clone()
        }
    }

    impl HttpClient for FakeHttp {
        fn send(
            &self,
            method: &str,
            url: &str,
            headers: &[(&str, &str)],
            body: Option<Vec<u8>>,
        ) -> Result<Reply, String> {
            let reply = (self.answer)(method, url, body.as_deref());
            self.sent.lock().unwrap().push((
                method.to_owned(),
                url.to_owned(),
                headers
                    .iter()
                    .map(|(n, v)| ((*n).to_owned(), (*v).to_owned()))
                    .collect(),
                body,
            ));
            reply
        }
    }
}

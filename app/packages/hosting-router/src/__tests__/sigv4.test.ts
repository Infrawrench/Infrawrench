import { describe, expect, it } from "vitest";
import { amzDate, signAwsRequest } from "../sigv4";

// AWS's published Signature Version 4 test suite (aws-sig-v4-test-suite):
// credentials AKIDEXAMPLE / wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY (AWS's
// documented example key, not a secret), region us-east-1, service
// "service", 2015-08-30T12:36:00Z, host example.amazonaws.com.
// https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
const credentials = {
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
};
const date = new Date(Date.UTC(2015, 7, 30, 12, 36, 0));
const scope = "AKIDEXAMPLE/20150830/us-east-1/service/aws4_request";

describe("SigV4", () => {
  it("formats x-amz-date", () => {
    expect(amzDate(date)).toBe("20150830T123600Z");
  });

  it("signs get-vanilla", async () => {
    const headers = await signAwsRequest({
      method: "GET",
      url: "https://example.amazonaws.com/",
      body: "",
      region: "us-east-1",
      service: "service",
      credentials,
      date,
    });
    expect(headers["x-amz-date"]).toBe("20150830T123600Z");
    expect(headers.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${scope}, SignedHeaders=host;x-amz-date, ` +
        "Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    );
  });

  it("signs post-vanilla-query", async () => {
    const headers = await signAwsRequest({
      method: "POST",
      url: "https://example.amazonaws.com/?Param1=value1",
      body: "",
      region: "us-east-1",
      service: "service",
      credentials,
      date,
    });
    expect(headers.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${scope}, SignedHeaders=host;x-amz-date, ` +
        "Signature=28038455d6de14eafc1f9222cf5aa6f1a96197d7deb8263271d420d138af7f11",
    );
  });

  it("signs the session token when there is one", async () => {
    const headers = await signAwsRequest({
      method: "GET",
      url: "https://example.amazonaws.com/",
      body: "",
      region: "us-east-1",
      service: "service",
      credentials: { ...credentials, sessionToken: "session-token-for-tests" },
      date,
    });
    expect(headers["x-amz-security-token"]).toBe("session-token-for-tests");
    expect(headers.authorization).toContain("SignedHeaders=host;x-amz-date;x-amz-security-token,");
  });
});

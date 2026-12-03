import { rule, type CryptoRule } from "../rule-types";

const RUBY = ["ruby"] as const;
const PHP = ["php"] as const;

const RUBY_OPENSSL = [/\bOpenSSL::/, /\brequire\s+["']openssl["']/];

/** Ruby against its OpenSSL binding. */
export const RUBY_RULES: readonly CryptoRule[] = [
  rule(
    "ruby.openssl.pkey-rsa",
    "RSA key created with OpenSSL::PKey",
    RUBY,
    RUBY_OPENSSL,
    /\bOpenSSL::PKey::RSA\.(?:new|generate)\b\(?\s*(\d{3,5})?/,
    "RSA",
    "stored-key",
    { keySize: "$1" },
  ),
  rule(
    "ruby.openssl.pkey-ec",
    "Elliptic-curve key created with OpenSSL::PKey",
    RUBY,
    RUBY_OPENSSL,
    /\bOpenSSL::PKey::EC\.(?:new|generate)\b\(?\s*(?:["']([\w-]+)["'])?/,
    "EC",
    "stored-key",
    { curve: "$1" },
  ),
  rule(
    "ruby.openssl.pkey-dsa-dh",
    "DSA or Diffie-Hellman key created with OpenSSL::PKey",
    RUBY,
    RUBY_OPENSSL,
    /\bOpenSSL::PKey::(DSA|DH)\.(?:new|generate)\b/,
    "$1",
    "stored-key",
  ),
  rule(
    "ruby.openssl.generate-key",
    "Key generated with OpenSSL::PKey.generate_key",
    RUBY,
    RUBY_OPENSSL,
    /\bOpenSSL::PKey\.generate_key\(\s*["']([\w-]+)["']/,
    "$1",
    "stored-key",
  ),
  rule(
    "ruby.jwt.asymmetric-alg",
    "Asymmetric JWT algorithm used with the jwt gem",
    RUBY,
    [/\brequire\s+["']jwt["']/],
    /\bJWT\.(?:encode|decode)\([^\n]{0,200}?["']((?:RS|PS|ES)(?:256|384|512)|ES256K|EdDSA|ED25519)["']/,
    "$1",
    "signature",
  ),
  rule(
    "ruby.ed25519",
    "Ed25519 key used with the ed25519 gem",
    RUBY,
    [/\brequire\s+["']ed25519["']/],
    /\bEd25519::SigningKey\b/,
    "Ed25519",
    "signature",
  ),
];

/** PHP: the openssl and sodium extensions are part of the language, so no import exists. */
export const PHP_RULES: readonly CryptoRule[] = [
  rule(
    "php.openssl.pkey-new",
    "Key pair generated with openssl_pkey_new",
    PHP,
    [],
    /\bopenssl_pkey_new\((?:[^;]{0,300}?OPENSSL_KEYTYPE_(RSA|EC|DSA|DH))?/,
    "$1",
    "stored-key",
    // With no key type the extension generates RSA.
    { builtin: true, fallbackAlgorithm: "RSA", confidence: "likely" },
  ),
  rule(
    "php.openssl.public-encrypt",
    "RSA encryption with the openssl extension",
    PHP,
    [],
    /\bopenssl_(?:public_encrypt|private_decrypt|private_encrypt|public_decrypt|seal|open)\(/,
    "RSA",
    "encryption",
    { builtin: true },
  ),
  rule(
    "php.openssl.sign",
    "Signature made or checked with the openssl extension",
    PHP,
    [],
    /\bopenssl_(?:sign|verify)\(/,
    "Classical public key",
    "signature",
    { builtin: true, confidence: "likely" },
  ),
  rule(
    "php.sodium.box",
    "X25519 key agreement with the sodium extension",
    PHP,
    [],
    /\bsodium_crypto_(?:box|kx|scalarmult)\w{0,40}\(/,
    "X25519",
    "key-exchange",
    { builtin: true },
  ),
  rule(
    "php.sodium.sign",
    "Ed25519 signature with the sodium extension",
    PHP,
    [],
    /\bsodium_crypto_sign\w{0,40}\(/,
    "Ed25519",
    "signature",
    { builtin: true },
  ),
  rule(
    "php.phpseclib.key",
    "Key created or loaded with phpseclib",
    PHP,
    [/\bphpseclib\d?\\/],
    /\b(RSA|EC|DSA|DH)::(?:createKey|createParameters|load|loadPrivateKey|loadPublicKey)\(/,
    "$1",
    "stored-key",
  ),
];

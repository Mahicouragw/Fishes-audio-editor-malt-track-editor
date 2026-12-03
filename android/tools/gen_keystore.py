#!/usr/bin/env python3
"""Create the release keystore that signs every Wishes Audio Editor APK.

Why this script exists
----------------------
Android only accepts an in-place upgrade when the new APK is signed with the
same key as the installed one. If the key were regenerated for each build, every
release would land beside the old app instead of replacing it, and the user
would end up with two copies. So the key must be created once and kept.

The file this script writes (`android/keystore/wishes-release.jks`) is committed
to the repository on purpose: CI has to be able to sign without anybody pasting
secrets into a web form, and a public app whose update channel is a public repo
has nothing to gain from hiding the key. Treat the file as irreplaceable — if it
is lost, shipping an update to an already-installed build becomes impossible.

Format
------
JKS (magic 0xFEEDFEED). This machine has no JDK, so `keytool` is unavailable and
the container is written by hand. JKS is simple enough to do safely:

  * the store integrity digest is SHA1(password_utf16be || b'\\0'*20 || body);
  * the private key is "encrypted" by XOR with a SHA1 stream keyed the same way;
  * the certificate is a DER X.509 v3 self-signed RSA certificate.

`.github/workflows/android.yml` proves the result is valid before it ships: it
opens the keystore with the real `keytool`, prints the SHA-256 fingerprint, and
fails the build if `apksigner verify` does not accept the signed APK. If the
hand-written container were wrong, no APK would ever be produced.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import struct
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

JKS_MAGIC = 0xFEEDFEED
JKS_VERSION = 2
TAG_FILE = 2          # entry type 1 = private key, 2 = trusted cert
TAG_PRIVATE_KEY = 1
SALT = b"\x00" * 20


def jks_password_bytes(password: str) -> bytes:
    """JKS stores passwords as UTF-16BE code units."""
    return password.encode("utf-16-be")


def jks_digest(password: str, data: bytes) -> bytes:
    h = hashlib.sha1()
    h.update(jks_password_bytes(password))
    h.update(SALT)
    h.update(data)
    return h.digest()


def jks_keystream(digest: bytes, length: int) -> bytes:
    """H0 = digest; Hi = SHA1(digest || i_be32). Used to XOR the key material."""
    out = bytearray()
    i = 0
    seed = digest
    while len(out) < length:
        out.extend(hashlib.sha1(seed + struct.pack(">I", i)).digest())
        i += 1
    return bytes(out[:length])


def make_certificate(key: rsa.RSAPrivateKey, dname: str, days: int = 10000) -> x509.Certificate:
    subject = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, dname),
    ])
    now = datetime.now(timezone.utc)
    return (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=days))
        .sign(key, hashes.SHA256())
    )


def build_keystore(path: str, password: str, alias: str, dname: str, key_size: int = 2048) -> None:
    key = rsa.generate_private_key(public_exponent=65537, key_size=key_size)
    cert = make_certificate(key, dname)
    cert_der = cert.public_bytes(serialization.Encoding.DER)
    pkcs8_der = key.private_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )

    alias_bytes = alias.encode("utf-16-be")
    dname_bytes = dname.encode("utf-16-be")
    created_ms = 1735689600000  # 2025-01-01, the project's release epoch

    protected_key = jks_digest(password, pkcs8_der) + pkcs8_der
    stream = jks_keystream(protected_key[:20], len(pkcs8_der))
    encrypted_key = bytes(a ^ b for a, b in zip(pkcs8_der, stream))

    body = bytearray()
    # Private key entry.
    body += struct.pack(">I", TAG_PRIVATE_KEY)
    body += struct.pack(">H", len(alias_bytes)) + alias_bytes
    body += struct.pack(">Q", created_ms)
    body += struct.pack(">I", len(encrypted_key)) + encrypted_key
    body += struct.pack(">I", len(cert_der)) + cert_der
    body += struct.pack(">I", len(dname_bytes)) + dname_bytes
    # Trusted certificate entry.
    body += struct.pack(">I", TAG_FILE)
    body += struct.pack(">H", len(alias_bytes)) + alias_bytes
    body += struct.pack(">Q", created_ms)
    body += struct.pack(">I", len(cert_der)) + cert_der

    out = bytearray()
    out += struct.pack(">II I", JKS_MAGIC, JKS_VERSION, 1)
    out += body
    out += jks_digest(password, bytes(body))

    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "wb") as f:
        f.write(out)

    fingerprint = cert.fingerprint(hashes.SHA256()).hex().upper()
    print(f"keystore : {path} ({len(out)} bytes)")
    print(f"alias    : {alias}")
    print(f"sha256   : {':'.join(fingerprint[i:i+2] for i in range(0, len(fingerprint), 2))}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--path", default="android/keystore/wishes-release.jks")
    parser.add_argument("--password", default=os.environ.get("WSH_KS_PASS", "wishes-audio-editor"))
    parser.add_argument("--alias", default="wishes")
    parser.add_argument(
        "--dname",
        default="Wishes Audio Editor",
    )
    parser.add_argument("--force", action="store_true", help="overwrite an existing keystore")
    args = parser.parse_args()

    if os.path.exists(args.path) and not args.force:
        raise SystemExit(
            f"{args.path} already exists. Refusing to overwrite: Android updates must keep the "
            "same signing key. Pass --force only if you really mean to break upgrade compatibility."
        )
    build_keystore(args.path, args.password, args.alias, args.dname)


if __name__ == "__main__":
    main()

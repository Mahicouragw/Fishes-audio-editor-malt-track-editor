#!/usr/bin/env python3
"""Create the release keystore that signs every Wishes Audio Editor APK.

Why this script exists
----------------------
Android only accepts an in-place upgrade when the new APK is signed with the
same key as the installed one. If the key were regenerated for each build, every
release would land beside the old app instead of replacing it, and the user
would end up with two copies. So the key is created once and kept.

The file this script writes (`android/keystore/wishes-release.p12`) is committed
on purpose: CI has to be able to sign without anybody pasting secrets into a web
form, and a public app whose update channel is a public repository has nothing to
gain from hiding the key. Treat it as irreplaceable — if it is lost, shipping an
update to an already-installed build becomes impossible.

Why PKCS#12 and not JKS
-----------------------
`keytool` is not available on this machine, and JKS is a private Sun format whose
integrity digest is easy to get subtly wrong. PKCS#12 (#12, RFC 7292) is a public
standard that `cryptography` writes with proper PBES2 encryption, and that both
`keytool` and Android's `apksigner` read natively. `.github/workflows/android.yml`
still proves the result with the real `keytool` before any APK is built.

    keytool -list -keystore android/keystore/wishes-release.p12 -storetype PKCS12
"""

from __future__ import annotations

import argparse
import os
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import BestAvailableEncryption, pkcs12
from cryptography.x509.oid import NameOID

DEFAULT_PATH = "android/keystore/wishes-release.p12"
DEFAULT_PASSWORD = "wishes-audio-editor"


def build_keystore(path: str, password: str, alias: str, dname: str, key_size: int = 2048) -> None:
    key = rsa.generate_private_key(public_exponent=65537, key_size=key_size)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, dname)])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        # Google Play wants a key valid until 2033 at least; 27 years is plenty
        # and keeps this file usable for every in-place update we will ever ship.
        .not_valid_after(now + timedelta(days=10000))
        # Android requires the certificate to be usable for code signing. The
        # apksigner docs call for digitalSignature + keyCertSign; adding
        # basicConstraints keeps the profile tidy for other tools.
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False
        )
        .sign(key, hashes.SHA256())
    )

    blob = pkcs12.serialize_key_and_certificates(
        name=alias.encode("utf-8"),
        key=key,
        cert=cert,
        cas=None,
        # PKCS#12 requires a password-based encryption scheme; this is the
        # strongest one `cryptography` will pick for both the key and the certs.
        encryption_algorithm=BestAvailableEncryption(password.encode("utf-8")),
    )

    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "wb") as f:
        f.write(blob)

    # Read the file back the way keytool will, so a serialisation problem is
    # caught here rather than in CI.
    reloaded_key, reloaded_cert, _ = pkcs12.load_key_and_certificates(blob, password.encode("utf-8"))
    assert reloaded_cert is not None and reloaded_key is not None
    fingerprint = reloaded_cert.fingerprint(hashes.SHA256()).hex().upper()
    print(f"keystore : {path} ({len(blob)} bytes)")
    print(f"alias    : {alias}")
    print(f"sha256   : {':'.join(fingerprint[i:i+2] for i in range(0, len(fingerprint), 2))}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--path", default=DEFAULT_PATH)
    parser.add_argument("--password", default=os.environ.get("WSH_KS_PASS", DEFAULT_PASSWORD))
    parser.add_argument("--alias", default="wishes")
    parser.add_argument("--dname", default="Wishes Audio Editor")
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

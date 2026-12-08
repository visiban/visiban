"""Throwaway certificate authorities for TLS tests (#863, #3001).

Built with ``cryptography`` (trustme is not a dependency). Each CA and each
issued certificate is written to its own temp directory, so every call yields
fresh paths.
"""

from __future__ import annotations

import dataclasses
import datetime
import pathlib
import tempfile

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID


@dataclasses.dataclass
class TestCA:
    __test__ = False  # not a pytest class

    certificate: x509.Certificate
    key: ec.EllipticCurvePrivateKey
    cert_path: str

    @property
    def pem(self) -> bytes:
        return self.certificate.public_bytes(serialization.Encoding.PEM)


def _now():
    return datetime.datetime.now(datetime.timezone.utc)


def _key_pem(key) -> bytes:
    return key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )


def _write(prefix: str, **files: bytes) -> dict[str, str]:
    tmp = tempfile.mkdtemp(prefix=prefix)
    paths = {}
    for name, data in files.items():
        path = pathlib.Path(tmp, name)
        path.write_bytes(data)
        paths[name] = str(path)
    return paths


def make_ca(common_name: str = "Visiban Test Root", *, ca: bool = True, expired: bool = False) -> TestCA:
    """A self-signed root. ``ca=False`` or ``expired=True`` build the bad cases."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])
    now = _now()
    not_after = now - datetime.timedelta(days=1) if expired else now + datetime.timedelta(days=2)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=3))
        .not_valid_after(not_after)
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True, content_commitment=False, key_encipherment=False,
                data_encipherment=False, key_agreement=False, key_cert_sign=ca, crl_sign=ca,
                encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    paths = _write("visiban-test-ca-", **{"ca.pem": certificate.public_bytes(serialization.Encoding.PEM)})
    return TestCA(certificate=certificate, key=key, cert_path=paths["ca.pem"])


def issue(ca: TestCA, hostname: str) -> tuple[str, str]:
    """A server certificate for *hostname* signed by *ca*: ``(cert_path, key_path)``."""
    key = ec.generate_private_key(ec.SECP256R1())
    now = _now()
    certificate = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, hostname)]))
        .issuer_name(ca.certificate.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(hostname)]), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca.key.public_key()), critical=False
        )
        .add_extension(x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .sign(ca.key, hashes.SHA256())
    )
    paths = _write(
        "visiban-test-leaf-",
        **{"cert.pem": certificate.public_bytes(serialization.Encoding.PEM), "key.pem": _key_pem(key)},
    )
    return paths["cert.pem"], paths["key.pem"]


def self_signed(hostname: str) -> tuple[str, str]:
    """A self-signed certificate that is its own CA, for *hostname* (#863's pinning tests)."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, hostname)])
    now = _now()
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(hostname)]), critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    paths = _write(
        "visiban-863-",
        **{"cert.pem": certificate.public_bytes(serialization.Encoding.PEM), "key.pem": _key_pem(key)},
    )
    return paths["cert.pem"], paths["key.pem"]


def private_key_pem() -> bytes:
    return _key_pem(ec.generate_private_key(ec.SECP256R1()))

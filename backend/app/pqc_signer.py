import json
import os
from pathlib import Path
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric import mldsa

KEY_DIR = Path(os.getenv("KEY_DIR", "/keys"))
SEED_PATH = KEY_DIR / "mldsa65.seed"
ALGORITHM = "ML-DSA-65 (NIST FIPS 204)"

def canonical_bytes(payload: dict) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")

def load_or_create_key() -> mldsa.MLDSA65PrivateKey:
    KEY_DIR.mkdir(parents=True, exist_ok=True)
    if SEED_PATH.exists():
        return mldsa.MLDSA65PrivateKey.from_seed_bytes(SEED_PATH.read_bytes())
    key = mldsa.MLDSA65PrivateKey.generate()
    SEED_PATH.write_bytes(key.private_bytes_raw())
    os.chmod(SEED_PATH, 0o600)
    return key

def sign_payload(payload: dict) -> dict:
    key = load_or_create_key()
    data = canonical_bytes(payload)
    sig = key.sign(data)
    pub = key.public_key().public_bytes_raw()
    return {
        "algorithm": ALGORITHM,
        "signature_hex": sig.hex(),
        "signature_bytes": len(sig),
        "public_key_hex": pub.hex(),
        "public_key_bytes": len(pub),
    }

def verify_payload(payload: dict, signature_hex: str, public_key_hex: str) -> bool:
    try:
        pub = mldsa.MLDSA65PublicKey.from_public_bytes(bytes.fromhex(public_key_hex))
        pub.verify(bytes.fromhex(signature_hex), canonical_bytes(payload))
        return True
    except (InvalidSignature, ValueError):
        return False

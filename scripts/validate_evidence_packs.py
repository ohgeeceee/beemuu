#!/usr/bin/env python3
"""Validate docs/evidence/ packs against their format contracts.

Three pack families live in docs/evidence/:

  - CAN broadcast packs (schema.json): any *.json that is not a schema and
    does not end in .uds.json, .kwp.json, or .obd2.json. Frame records
    {id, data, expected, source, captured_at}.
  - UDS DID packs (schema-uds.json): *.uds.json. DID read records keyed to a
    community profile parameter, cross-checked here against the profile
    itself (DID and decode must match the profile's claims).
  - KWP2000 & OBD2 packs (schema-kwp-obd2.json): *.kwp.json and *.obd2.json.
    Standalone diagnostic capture records validated against the schema without
    cross-checking community profiles.

The JSON Schema documents are the human-readable contract; this script is
the enforced one (the repo runs stdlib-only Python, no jsonschema
dependency). CI exercises it via backend/tests/test_evidence_packs.py.

Usage: python scripts/validate_evidence_packs.py  (exit 1 on any error)
"""
from __future__ import annotations

import json
import re
import sys
import tomllib
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
EVIDENCE_DIR = REPO_ROOT / "docs" / "evidence"
PROFILES_DIR = REPO_ROOT / "community" / "profiles"

CAN_ID_RE = re.compile(r"^0x[0-9A-Fa-f]{1,4}$")
DID_RE = re.compile(r"^0x[0-9A-Fa-f]{4}$")
TARGET_RE = re.compile(r"^0x[0-9A-Fa-f]{2,4}$")
HEX_BYTES_RE = re.compile(r"^[0-9A-Fa-f]{2}(?:\s+[0-9A-Fa-f]{2})*$")
NRC_RE = re.compile(r"^0x[0-9A-Fa-f]{2}$")
UDS_RESULTS = {"pass", "fail", "inconclusive"}
ADAPTER_KINDS = {"enet", "kdcan"}
KWP_OBD2_PROTOCOLS = {"kwp2000", "obd2"}
KWP_OBD2_ADAPTER_KINDS = {"enet", "kdcan", "obd2"}

UDS_REQUIRED = [
    "profile", "param", "did", "decode", "expected", "result",
    "vehicle", "firmware", "adapter", "source", "captured_at",
]
KWP_OBD2_REQUIRED = [
    "protocol", "target", "request", "decode", "expected", "result",
    "vehicle", "adapter", "source", "captured_at",
]


def _is_iso8601(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def _is_byte_list(value: object, n: int | None = None) -> bool:
    if not isinstance(value, list):
        return False
    if n is not None and len(value) != n:
        return False
    return all(isinstance(b, int) and 0 <= b <= 255 for b in value)


def load_profiles() -> dict[str, dict[str, dict]]:
    """profile id -> {param id -> {query, decode}} for shipped profiles."""
    out: dict[str, dict[str, dict]] = {}
    for path in sorted(PROFILES_DIR.glob("*.toml")):
        data = tomllib.loads(path.read_text(encoding="utf-8"))
        for prof in data.get("profile", []):
            pid = prof.get("id", "")
            if pid.startswith("test"):
                continue
            out[pid] = {
                p.get("id", ""): {"query": p.get("query", ""),
                                   "decode": p.get("decode", "")}
                for p in prof.get("param", [])
            }
    return out


def validate_can_records(records: object, name: str) -> list[str]:
    errors: list[str] = []
    if not isinstance(records, list):
        return [f"{name}: top level must be an array"]
    for i, r in enumerate(records):
        tag = f"{name}[{i}]"
        if not isinstance(r, dict):
            errors.append(f"{tag}: record must be an object")
            continue
        if not (isinstance(r.get("id"), str) and CAN_ID_RE.match(r["id"])):
            errors.append(f"{tag}: id must match 0x.. hex form, got {r.get('id')!r}")
        if not _is_byte_list(r.get("data"), 8):
            errors.append(f"{tag}: data must be exactly 8 bytes (0-255)")
        if not isinstance(r.get("expected"), dict) or not r["expected"]:
            errors.append(f"{tag}: expected must be a non-empty object")
        if not (isinstance(r.get("source"), str) and len(r["source"]) >= 5):
            errors.append(f"{tag}: source (provenance) missing or too short")
        if not _is_iso8601(r.get("captured_at")):
            errors.append(f"{tag}: captured_at must be ISO 8601, got {r.get('captured_at')!r}")
    return errors


def validate_uds_records(records: object, name: str,
                         profiles: dict[str, dict[str, dict]]) -> list[str]:
    errors: list[str] = []
    if not isinstance(records, list):
        return [f"{name}: top level must be an array"]
    for i, r in enumerate(records):
        tag = f"{name}[{i}]"
        if not isinstance(r, dict):
            errors.append(f"{tag}: record must be an object")
            continue
        missing = [f for f in UDS_REQUIRED if f not in r]
        if missing:
            # Deeper checks assume the required keys exist.
            errors.append(f"{tag}: missing required field(s): {', '.join(missing)}")
            continue

        pid, param = r["profile"], r["param"]
        prof = profiles.get(pid)
        if prof is None:
            errors.append(f"{tag}: unknown profile {pid!r}")
            continue
        spec = prof.get(param)
        if spec is None:
            errors.append(f"{tag}: profile {pid!r} has no param {param!r}")
            continue

        query = spec["query"]
        if not query.startswith("did:"):
            errors.append(
                f"{tag}: param {pid}/{param} is {query!r} in the profile; "
                "UDS evidence requires a did: query")
        else:
            want_did = "0x" + query[4:].upper()
            if not (isinstance(r.get("did"), str) and DID_RE.match(r["did"])):
                errors.append(f"{tag}: did must match 0xXXXX form, got {r.get('did')!r}")
            elif r["did"].upper() != want_did.upper():
                errors.append(
                    f"{tag}: did {r['did']} disagrees with profile query "
                    f"{query} ({want_did})")
        if r.get("decode") != spec["decode"]:
            errors.append(
                f"{tag}: decode {r.get('decode')!r} disagrees with profile "
                f"decode {spec['decode']!r}")

        expected = r.get("expected", {})
        if not isinstance(expected, dict) or "value" not in expected or "unit" not in expected:
            errors.append(f"{tag}: expected must carry value and unit")

        result = r.get("result")
        if result not in UDS_RESULTS:
            errors.append(f"{tag}: result must be one of {sorted(UDS_RESULTS)}")

        response, nrc = r.get("response"), r.get("nrc")
        if response is not None and not _is_byte_list(response):
            errors.append(f"{tag}: response must be a byte array")
        if nrc is not None and not (isinstance(nrc, str) and NRC_RE.match(nrc)):
            errors.append(f"{tag}: nrc must match 0xNN form, got {nrc!r}")
        if result == "pass":
            if not response:
                errors.append(f"{tag}: result=pass requires a positive response")
            elif isinstance(response, list) and len(response) >= 3:
                if response[0] != 0x62:
                    errors.append(f"{tag}: positive response must start with 0x62")
                elif isinstance(r.get("did"), str) and DID_RE.match(r["did"]):
                    want = int(r["did"], 16)
                    if [response[1], response[2]] != [want >> 8, want & 0xFF]:
                        errors.append(f"{tag}: response DID echo does not match did")
        elif response is None and nrc is None:
            errors.append(f"{tag}: non-pass record still needs response or nrc")

        vehicle = r.get("vehicle", {})
        if not isinstance(vehicle, dict) or not vehicle.get("chassis"):
            errors.append(f"{tag}: vehicle.chassis is required")
        firmware = r.get("firmware", {})
        if not isinstance(firmware, dict) or not firmware:
            errors.append(f"{tag}: firmware must carry at least one identity field")
        adapter = r.get("adapter", {})
        if not isinstance(adapter, dict) or adapter.get("kind") not in ADAPTER_KINDS:
            errors.append(f"{tag}: adapter.kind must be one of {sorted(ADAPTER_KINDS)}")
        if not (isinstance(r.get("source"), str) and len(r["source"]) >= 5):
            errors.append(f"{tag}: source (provenance) missing or too short")
        if not _is_iso8601(r.get("captured_at")):
            errors.append(f"{tag}: captured_at must be ISO 8601, got {r.get('captured_at')!r}")
    return errors


def validate_kwp_obd2_records(records: object, name: str) -> list[str]:
    errors: list[str] = []
    if not isinstance(records, list):
        return [f"{name}: top level must be an array"]
    for i, r in enumerate(records):
        tag = f"{name}[{i}]"
        if not isinstance(r, dict):
            errors.append(f"{tag}: record must be an object")
            continue
        missing = [f for f in KWP_OBD2_REQUIRED if f not in r]
        if missing:
            errors.append(f"{tag}: missing required field(s): {', '.join(missing)}")
            continue

        if r.get("protocol") not in KWP_OBD2_PROTOCOLS:
            errors.append(
                f"{tag}: protocol must be one of {sorted(KWP_OBD2_PROTOCOLS)}, "
                f"got {r.get('protocol')!r}")

        if not (isinstance(r.get("target"), str) and TARGET_RE.match(r["target"])):
            errors.append(
                f"{tag}: target must match 0x.. hex form (2-4 hex digits), "
                f"got {r.get('target')!r}")

        req = r.get("request")
        if not (isinstance(req, str) and HEX_BYTES_RE.match(req.strip())):
            errors.append(
                f"{tag}: request must be a space-separated hex byte string, "
                f"got {req!r}")

        if not (isinstance(r.get("decode"), str) and len(r["decode"]) >= 2):
            errors.append(f"{tag}: decode must be a non-empty string")

        expected = r.get("expected", {})
        if (not isinstance(expected, dict)
                or "value" not in expected
                or "unit" not in expected
                or not isinstance(expected["unit"], str)):
            errors.append(f"{tag}: expected must carry value and unit")

        result = r.get("result")
        if result not in UDS_RESULTS:
            errors.append(f"{tag}: result must be one of {sorted(UDS_RESULTS)}")

        response, nrc = r.get("response"), r.get("nrc")
        if response is not None and not _is_byte_list(response):
            errors.append(f"{tag}: response must be a byte array")
        if nrc is not None and not (isinstance(nrc, str) and NRC_RE.match(nrc)):
            errors.append(f"{tag}: nrc must match 0xNN form, got {nrc!r}")
        if result == "pass":
            if not response or not _is_byte_list(response) or len(response) < 2:
                errors.append(f"{tag}: result=pass requires a positive response")
        elif response is None and nrc is None:
            errors.append(f"{tag}: non-pass record still needs response or nrc")

        vehicle = r.get("vehicle", {})
        if not isinstance(vehicle, dict) or not (
            isinstance(vehicle.get("chassis"), str) and len(vehicle["chassis"]) >= 2
        ):
            errors.append(f"{tag}: vehicle.chassis is required")

        firmware = r.get("firmware")
        if firmware is not None and (not isinstance(firmware, dict) or not firmware):
            errors.append(f"{tag}: firmware must carry at least one identity field")

        adapter = r.get("adapter", {})
        if not isinstance(adapter, dict) or adapter.get("kind") not in KWP_OBD2_ADAPTER_KINDS:
            errors.append(
                f"{tag}: adapter.kind must be one of {sorted(KWP_OBD2_ADAPTER_KINDS)}")

        if not (isinstance(r.get("source"), str) and len(r["source"]) >= 5):
            errors.append(f"{tag}: source (provenance) missing or too short")
        if not _is_iso8601(r.get("captured_at")):
            errors.append(f"{tag}: captured_at must be ISO 8601, got {r.get('captured_at')!r}")
    return errors


def pack_has_passing_record(pack_path: Path, profile: str, param: str) -> bool:
    """True if the UDS pack holds a result=pass record for profile/param.

    The coverage ledger uses this: a [needs verification] entry may flip to
    status = "evidence" only when the referenced pack proves the parameter
    on a real car — never on a fail or inconclusive capture.
    """
    try:
        records = json.loads(pack_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False
    if not isinstance(records, list):
        return False
    return any(
        isinstance(r, dict)
        and r.get("profile") == profile
        and r.get("param") == param
        and r.get("result") == "pass"
        for r in records
    )


def validate_repo_packs(root: Path = REPO_ROOT) -> list[str]:
    evidence = root / "docs" / "evidence"
    profiles = load_profiles()
    errors: list[str] = []
    for path in sorted(evidence.glob("*.json")):
        if path.stem in ("schema", "schema-uds", "schema-kwp-obd2"):
            continue
        name = path.name
        try:
            records = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            errors.append(f"{name}: invalid JSON: {exc}")
            continue
        if name.endswith(".uds.json"):
            errors += validate_uds_records(records, name, profiles)
        elif name.endswith(".kwp.json") or name.endswith(".obd2.json"):
            errors += validate_kwp_obd2_records(records, name)
        else:
            errors += validate_can_records(records, name)
    return errors


def main() -> int:
    errors = validate_repo_packs()
    if errors:
        print(f"FAIL — {len(errors)} evidence pack problem(s):")
        for e in errors:
            print(f"  {e}")
        return 1
    print("OK — evidence packs valid")
    return 0


if __name__ == "__main__":
    sys.exit(main())

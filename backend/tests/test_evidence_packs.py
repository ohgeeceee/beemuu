"""Tests for scripts/validate_evidence_packs.py.

The validator is the enforced half of the docs/evidence/ contracts
(schema.json for CAN broadcast packs, schema-uds.json for UDS DID packs).
These tests exercise the validator against in-test fixtures and validate
whatever real packs ship in docs/evidence/.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "validate_evidence_packs.py"


@pytest.fixture(scope="module")
def validator():
    spec = importlib.util.spec_from_file_location(
        "validate_evidence_packs", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


@pytest.fixture(scope="module")
def profiles(validator):
    return validator.load_profiles()


def _good_uds_record() -> dict:
    """A valid UDS record for b58/hpfp_rail (did:44F0, u16_tenths).

    0x044C = 1100 -> u16_tenths -> 110.0 bar. Fixture only; not a real
    capture and never shipped under docs/evidence/.
    """
    return {
        "profile": "b58",
        "param": "hpfp_rail",
        "did": "0x44F0",
        "decode": "u16_tenths",
        "request": "22 44 F0",
        "response": [0x62, 0x44, 0xF0, 0x04, 0x4C],
        "expected": {"value": 110.0, "unit": "bar"},
        "result": "pass",
        "vehicle": {"chassis": "G20", "engine": "B58"},
        "firmware": {"sw": "08.14", "integration_level": "F020-21-03-500"},
        "adapter": {"kind": "enet"},
        "source": "validator fixture",
        "captured_at": "2026-11-29T00:00:00Z",
    }


def _uds_errors(validator, profiles, records):
    return validator.validate_uds_records(records, "fixture.uds.json", profiles)


def test_repo_packs_are_valid(validator):
    errors = validator.validate_repo_packs()
    assert not errors, f"docs/evidence/ packs fail validation: {errors}"


def test_good_uds_record_passes(validator, profiles):
    assert _uds_errors(validator, profiles, [_good_uds_record()]) == []


def test_missing_required_field_is_caught(validator, profiles):
    rec = _good_uds_record()
    del rec["adapter"]
    errors = _uds_errors(validator, profiles, [rec])
    assert any("adapter" in e for e in errors)


def test_decode_must_match_profile(validator, profiles):
    rec = _good_uds_record()
    rec["decode"] = "u16"
    errors = _uds_errors(validator, profiles, [rec])
    assert any("decode" in e for e in errors)


def test_did_must_match_profile_query(validator, profiles):
    rec = _good_uds_record()
    rec["did"] = "0x44F1"
    rec["response"] = [0x62, 0x44, 0xF1, 0x04, 0x4C]
    errors = _uds_errors(validator, profiles, [rec])
    assert any("disagrees with profile query" in e for e in errors)


def test_pass_requires_positive_response(validator, profiles):
    rec = _good_uds_record()
    del rec["response"]
    errors = _uds_errors(validator, profiles, [rec])
    assert any("result=pass requires" in e for e in errors)


def test_response_echo_must_match_did(validator, profiles):
    rec = _good_uds_record()
    rec["response"] = [0x62, 0x44, 0xF1, 0x04, 0x4C]
    errors = _uds_errors(validator, profiles, [rec])
    assert any("DID echo" in e for e in errors)


def test_nrc_only_record_is_valid_evidence_of_failure(validator, profiles):
    rec = _good_uds_record()
    del rec["response"]
    rec["nrc"] = "0x31"
    rec["result"] = "fail"
    assert _uds_errors(validator, profiles, [rec]) == []


def test_expected_requires_unit(validator, profiles):
    rec = _good_uds_record()
    rec["expected"] = {"value": 110.0}
    errors = _uds_errors(validator, profiles, [rec])
    assert any("unit" in e for e in errors)


def test_unknown_profile_is_caught(validator, profiles):
    rec = _good_uds_record()
    rec["profile"] = "w12"
    errors = _uds_errors(validator, profiles, [rec])
    assert any("unknown profile" in e for e in errors)


def test_obd_param_rejected_in_uds_pack(validator, profiles):
    rec = _good_uds_record()
    rec["profile"] = "n52"
    rec["param"] = "fuel_rate_lh"
    rec["did"] = "0x005E"
    rec["decode"] = "u16_fiftieths"
    rec["response"] = [0x62, 0x00, 0x5E, 0x01, 0x90]
    errors = _uds_errors(validator, profiles, [rec])
    assert any("did: query" in e for e in errors)


def test_pack_has_passing_record(validator, tmp_path):
    pack = tmp_path / "b58.uds.json"
    pack.write_text(json.dumps([_good_uds_record()]), encoding="utf-8")
    assert validator.pack_has_passing_record(pack, "b58", "hpfp_rail")
    assert not validator.pack_has_passing_record(pack, "b58", "maf")
    fail_only = _good_uds_record()
    fail_only["result"] = "fail"
    pack.write_text(json.dumps([fail_only]), encoding="utf-8")
    assert not validator.pack_has_passing_record(pack, "b58", "hpfp_rail")


def _good_kwp_record() -> dict:
    return {
        "protocol": "kwp2000",
        "target": "0x12",
        "request": "21 01",
        "decode": "u16_be",
        "response": [0x61, 0x01, 0x02, 0xEE],
        "expected": {"value": 750, "unit": "rpm"},
        "result": "pass",
        "vehicle": {"chassis": "E46", "engine": "M54B30"},
        "firmware": {"ecu": "MS43", "hw": "7545150"},
        "adapter": {"kind": "kdcan", "latency_timer_ms": 1},
        "source": "validator fixture",
        "captured_at": "2026-12-22T00:00:00Z",
    }


def _good_obd2_record() -> dict:
    return {
        "protocol": "obd2",
        "target": "0x7E0",
        "request": "01 0C",
        "decode": "obd2_rpm",
        "response": [0x41, 0x0C, 0x0B, 0xB8],
        "expected": {"value": 750.0, "unit": "rpm"},
        "result": "pass",
        "vehicle": {"chassis": "E90", "engine": "N52"},
        "adapter": {"kind": "obd2"},
        "source": "validator fixture",
        "captured_at": "2026-12-22T00:00:00Z",
    }


def _kwp_obd2_errors(validator, records):
    return validator.validate_kwp_obd2_records(records, "fixture.kwp.json")


def test_good_kwp_and_obd2_records_pass(validator):
    assert _kwp_obd2_errors(validator, [_good_kwp_record(), _good_obd2_record()]) == []


def test_kwp_obd2_rejects_unknown_protocol(validator):
    rec = _good_kwp_record()
    rec["protocol"] = "uds"
    errors = _kwp_obd2_errors(validator, [rec])
    assert any("protocol" in e for e in errors)


def test_kwp_obd2_requires_response_on_pass(validator):
    rec = _good_kwp_record()
    del rec["response"]
    errors = _kwp_obd2_errors(validator, [rec])
    assert any("result=pass requires" in e for e in errors)


def test_kwp_obd2_rejects_missing_unit(validator):
    rec = _good_obd2_record()
    rec["expected"] = {"value": 750.0}
    errors = _kwp_obd2_errors(validator, [rec])
    assert any("unit" in e for e in errors)


"""The vendored V2 code is exactly the pinned source plus documented patch 0001."""
import hashlib
import json
import os
from pathlib import Path

import pytest

from carelink_personal_service import SERVICE_ROOT, VENDOR_DIR

PIN = json.loads((VENDOR_DIR / "SOURCE_PIN.json").read_text(encoding="utf-8"))
REFERENCE = Path(os.environ.get("CARELINK_V2_REFERENCE",
                                "C:/Users/3mair/Downloads/CareLink-ML-V2/CareLink-ML-V2"))


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_every_vendored_file_matches_its_pinned_hash():
    for item in PIN["files"]:
        assert sha(SERVICE_ROOT / item["vendoredAs"]) == item["vendoredSha256"], item["path"]
        if not item["modified"]:
            assert item["vendoredSha256"] == item["originalSha256"], item["path"]


def test_pin_id_is_derived_from_the_original_hashes():
    files = sorted(PIN["files"], key=lambda item: item["path"])
    lines = [f"{item['originalSha256']}  {item['path']}\n" for item in files]
    assert hashlib.sha256("".join(lines).encode()).hexdigest() == PIN["pinSha256"]
    assert PIN["pinId"] == "v2-src-" + PIN["pinSha256"][:12]


def test_patch_0001_is_the_only_difference_and_is_additive():
    patch = (VENDOR_DIR / "patches" / "0001-dashboard-finding-lifecycle.patch").read_text(encoding="utf-8")
    assert sha(VENDOR_DIR / "patches" / "0001-dashboard-finding-lifecycle.patch") == PIN["patches"][0]["sha256"]
    added = [line[1:] for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++")]
    removed = [line for line in patch.splitlines() if line.startswith("-") and not line.startswith("---")]
    assert removed == [] and len(added) == 6
    patched = (VENDOR_DIR / "personal_dashboard_adapter.py").read_text(encoding="utf-8").splitlines(keepends=True)
    original = [line for line in patched if line.rstrip("\n") not in added]
    item = next(i for i in PIN["files"] if i["path"] == "personal_dashboard_adapter.py")
    assert hashlib.sha256("".join(original).encode()).hexdigest() == item["originalSha256"]


@pytest.mark.skipif(not REFERENCE.exists(), reason="teammate reference folder not present")
def test_pin_still_matches_the_read_only_reference_folder():
    for item in PIN["files"]:
        assert sha(REFERENCE / item["path"]) == item["originalSha256"], item["path"]

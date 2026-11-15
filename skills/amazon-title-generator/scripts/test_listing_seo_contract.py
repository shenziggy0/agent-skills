#!/usr/bin/env python3
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock
from contextlib import redirect_stderr, redirect_stdout
import io


SCRIPT_DIR = Path(__file__).resolve().parent
FIXTURE_DIR = SCRIPT_DIR / "fixtures" / "listing-seo"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from listing_seo_contract import (  # noqa: E402
    ContractError,
    main,
    normalize_import_rows,
    normalize_sellersprite_payload,
    parse_csv_import,
    plan_keywords,
    validate_and_commit,
    validate_basic_listing,
    validate_listing,
)


def seller_payload(items=None, **overrides):
    payload = {
        "status": "success",
        "source": "sellersprite",
        "mode": "official_api",
        "api": "keyword-miner",
        "query": {
            "marketplace": "US",
            "month": "202607",
            "keywords": ["gaming chair"],
        },
        "request": {"requestId": "ss-test-request"},
        "items": items
        or [
            {
                "keyword": "gaming chair",
                "monthlySearchVolume": 42000,
                "missingFields": [],
                "raw": {"keyword": "gaming chair", "searches": 42000},
            }
        ],
        "warnings": [],
    }
    payload.update(overrides)
    return payload


def dataset_items(count):
    return [
        {
            "keyword": f"chair keyword {index:02d}",
            "monthlySearchVolume": 50000 - index * 1000,
            "sourceRank": index + 1,
            "missingFields": [],
        }
        for index in range(count)
    ]


def dataset_for(items):
    return {
        "schemaVersion": "amazon-keyword-dataset/v1",
        "source": {
            "provider": "test-library",
            "marketplace": "US",
            "dataMonth": "202607",
            "fetchedAt": "2026-07-27T00:00:00Z",
            "query": {"seedKeywords": ["chair"]},
        },
        "items": items,
        "warnings": [],
    }


def eligibility_for(items, excluded=None):
    excluded = excluded or {}
    return {
        "schemaVersion": "amazon-keyword-eligibility/v1",
        "decisions": [
            (
                {
                    "keyword": item["keyword"],
                    "disposition": "excluded",
                    "reason": excluded[item["keyword"]],
                }
                if item["keyword"] in excluded
                else {"keyword": item["keyword"], "disposition": "eligible"}
            )
            for item in items
            if "monthlySearchVolume" in item
        ],
    }


def small_plan():
    items = [
        {
            "keyword": keyword,
            "monthlySearchVolume": 50000 - index * 5000,
            "sourceRank": index + 1,
            "missingFields": [],
        }
        for index, keyword in enumerate(
            [
                "gaming chair",
                "ergonomic chair",
                "lumbar support",
                "adjustable armrests",
                "home office chair",
            ]
        )
    ]
    return plan_keywords(dataset_for(items), eligibility_for(items))


def valid_listing(plan=None):
    plan = plan or small_plan()
    search_terms = plan["searchTerms"]
    return {
        "brand": "Example",
        "titles": ["Example Gaming Chair with Ergonomic Lumbar Support"],
        "recommendedTitle": "Example Gaming Chair with Ergonomic Lumbar Support",
        "itemHighlight": "Adjustable support for a comfortable home office setup",
        "bullets": [
            "Gaming chair design with an ergonomic chair profile for daily seating.",
            "Built-in lumbar support helps maintain a supported sitting position.",
            "Adjustable armrests adapt to desk height and preferred posture.",
            "A home office chair suited to work, study, and gaming setups.",
            "Verified product facts are presented without unsupported claims.",
        ],
        "searchTerms": search_terms,
        "description": "A practical chair for gaming and home office use.",
        "notes": {
            "marketplace": "Amazon.com",
            "category": "Home Office Furniture",
            "isMediaCategory": False,
            "policyCheckedAt": "2026-07-27",
            "assumptions": [],
        },
    }


class NormalizeTests(unittest.TestCase):
    def test_cli_invalid_arguments_return_stable_json_without_stderr(self):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            result = main(["normalize"])
        payload = json.loads(stdout.getvalue())
        self.assertEqual(result, 1)
        self.assertEqual(payload["error"]["code"], "invalid_cli_argument")
        self.assertEqual(stderr.getvalue(), "")

    def test_normalizes_sellersprite_contract_and_preserves_provenance(self):
        result = normalize_sellersprite_payload(
            seller_payload(),
            fetched_at="2026-07-27T01:02:03Z",
        )
        self.assertEqual(result["schemaVersion"], "amazon-keyword-dataset/v1")
        self.assertEqual(result["source"]["provider"], "sellersprite")
        self.assertEqual(result["source"]["marketplace"], "US")
        self.assertEqual(result["source"]["dataMonth"], "202607")
        self.assertEqual(result["source"]["fetchedAt"], "2026-07-27T01:02:03Z")
        self.assertEqual(result["source"]["query"]["seedKeywords"], ["gaming chair"])
        self.assertEqual(result["items"][0]["monthlySearchVolume"], 42000)
        self.assertEqual(result["items"][0]["sourceRank"], 1)
        self.assertNotIn("raw", result["items"][0])

    def test_normalizes_explicit_json_rows_without_guessing_columns(self):
        rows = [{"phrase": "desk chair", "monthly": "12,345"}]
        result = normalize_import_rows(
            rows,
            provider="helium10-export",
            marketplace="US",
            data_month="202607",
            keyword_column="phrase",
            volume_column="monthly",
            fetched_at="2026-07-27T00:00:00Z",
        )
        self.assertEqual(result["source"]["provider"], "helium10-export")
        self.assertEqual(result["items"][0]["keyword"], "desk chair")
        self.assertEqual(result["items"][0]["monthlySearchVolume"], 12345)

    def test_parses_explicit_csv_columns(self):
        result = parse_csv_import(
            "Keyword,Monthly Volume\nmesh chair,\"8,765\"\n",
            provider="jungle-scout-export",
            marketplace="US",
            data_month="202607",
            keyword_column="Keyword",
            volume_column="Monthly Volume",
            fetched_at="2026-07-27T00:00:00Z",
        )
        self.assertEqual(result["items"][0]["keyword"], "mesh chair")
        self.assertEqual(result["items"][0]["monthlySearchVolume"], 8765)

    def test_requires_provider_marketplace_and_data_month(self):
        for field, kwargs in [
            ("provider", {"provider": ""}),
            ("marketplace", {"marketplace": ""}),
            ("dataMonth", {"data_month": ""}),
        ]:
            with self.subTest(field=field):
                defaults = {
                    "provider": "library",
                    "marketplace": "US",
                    "data_month": "202607",
                    "keyword_column": "keyword",
                    "volume_column": "volume",
                }
                defaults.update(kwargs)
                with self.assertRaises(ContractError) as caught:
                    normalize_import_rows(
                        [{"keyword": "chair", "volume": 10}],
                        **defaults,
                    )
                self.assertEqual(caught.exception.code, "keyword_period_missing" if field == "dataMonth" else "keyword_dataset_invalid")

    def test_missing_or_invalid_volume_is_explicit_and_never_defaulted(self):
        result = normalize_import_rows(
            [
                {"keyword": "missing volume"},
                {"keyword": "bad volume", "volume": "not-a-number"},
                {"keyword": "real zero", "volume": 0},
            ],
            provider="library",
            marketplace="US",
            data_month="202607",
            keyword_column="keyword",
            volume_column="volume",
        )
        self.assertNotIn("monthlySearchVolume", result["items"][0])
        self.assertNotIn("monthlySearchVolume", result["items"][1])
        self.assertEqual(result["items"][2]["monthlySearchVolume"], 0)
        self.assertIn("monthlySearchVolume", result["items"][0]["missingFields"])
        self.assertIn("missing_monthly_search_volume", result["items"][0]["issues"])
        self.assertIn("invalid_monthly_search_volume", result["items"][1]["issues"])

    def test_rejects_sensitive_source_fields_without_echoing_values(self):
        secret = "do-not-leak-this-value"
        with self.assertRaises(ContractError) as caught:
            normalize_sellersprite_payload(
                seller_payload(secret_key=secret),
            )
        self.assertEqual(caught.exception.code, "sensitive_keyword_source_data")
        self.assertNotIn(secret, str(caught.exception))


class PlanTests(unittest.TestCase):
    def test_normalizes_nfkc_case_and_punctuation_and_keeps_highest_volume(self):
        items = [
            {
                "keyword": "ＧＡＭＩＮＧ－ＣＨＡＩＲ",
                "monthlySearchVolume": 10000,
                "sourceRank": 1,
                "missingFields": [],
            },
            {
                "keyword": "gaming chair",
                "monthlySearchVolume": 12000,
                "sourceRank": 2,
                "missingFields": [],
            },
            {
                "keyword": "mesh chair",
                "monthlySearchVolume": 9000,
                "sourceRank": 3,
                "missingFields": [],
            },
        ]
        eligibility = {
            "schemaVersion": "amazon-keyword-eligibility/v1",
            "decisions": [
                {"keyword": "gaming chair", "disposition": "eligible"},
                {"keyword": "mesh chair", "disposition": "eligible"},
            ],
        }
        result = plan_keywords(dataset_for(items), eligibility)
        self.assertEqual(result["topKeywords"][0]["normalizedKeyword"], "gaming chair")
        self.assertEqual(result["topKeywords"][0]["monthlySearchVolume"], 12000)
        self.assertEqual(len(result["topKeywords"]), 2)
        self.assertIn("duplicate_volume_conflict", result["warnings"])

    def test_requires_explicit_eligibility_for_every_valid_unique_keyword(self):
        items = dataset_items(2)
        eligibility = {
            "schemaVersion": "amazon-keyword-eligibility/v1",
            "decisions": [
                {"keyword": items[0]["keyword"], "disposition": "eligible"},
            ],
        }
        with self.assertRaises(ContractError) as caught:
            plan_keywords(dataset_for(items), eligibility)
        self.assertEqual(caught.exception.code, "keyword_eligibility_incomplete")
        self.assertIn(items[1]["keyword"], caught.exception.details["missingKeywords"])

    def test_excludes_irrelevant_high_volume_keyword_with_reason(self):
        items = dataset_items(21)
        risky = {
            "keyword": "competitor trademark chair",
            "monthlySearchVolume": 999999,
            "sourceRank": 1,
            "missingFields": [],
        }
        items.insert(0, risky)
        eligibility = eligibility_for(
            items,
            excluded={risky["keyword"]: "trademark_or_brand_risk"},
        )
        result = plan_keywords(dataset_for(items), eligibility)
        top_words = {item["keyword"] for item in result["topKeywords"]}
        self.assertNotIn(risky["keyword"], top_words)
        excluded = {
            item["keyword"]: item["reason"]
            for item in result["excludedKeywords"]
        }
        self.assertEqual(excluded[risky["keyword"]], "trademark_or_brand_risk")

    def test_top_twenty_are_volume_descending_with_stable_ties(self):
        items = dataset_items(22)
        items[4]["monthlySearchVolume"] = items[3]["monthlySearchVolume"]
        items[4]["sourceRank"] = 2
        result = plan_keywords(dataset_for(items), eligibility_for(items))
        self.assertEqual(len(result["topKeywords"]), 20)
        volumes = [item["monthlySearchVolume"] for item in result["topKeywords"]]
        self.assertEqual(volumes, sorted(volumes, reverse=True))
        tied = [
            item
            for item in result["topKeywords"]
            if item["monthlySearchVolume"] == items[3]["monthlySearchVolume"]
        ]
        self.assertEqual([item["sourceRank"] for item in tied], sorted(item["sourceRank"] for item in tied))

    def test_fewer_than_twenty_uses_all_without_fabrication(self):
        items = dataset_items(12)
        result = plan_keywords(dataset_for(items), eligibility_for(items))
        self.assertEqual(len(result["topKeywords"]), 12)
        self.assertIn("insufficient_eligible_keywords", result["warnings"])
        self.assertEqual(result["eligibleKeywordCount"], 12)

    def test_search_terms_are_deterministic_and_fit_utf8_budget(self):
        items = [
            {
                "keyword": f"关键词{index:02d} extra phrase",
                "monthlySearchVolume": 50000 - index,
                "sourceRank": index + 1,
                "missingFields": [],
            }
            for index in range(30)
        ]
        result = plan_keywords(dataset_for(items), eligibility_for(items))
        self.assertLessEqual(len(result["searchTerms"].encode("utf-8")), 250)
        included_volumes = [
            item["monthlySearchVolume"]
            for item in result["searchTermKeywords"]
        ]
        self.assertEqual(included_volumes, sorted(included_volumes, reverse=True))
        self.assertTrue(
            any(
                item["reason"] == "search_terms_byte_limit"
                for item in result["omittedSearchTermKeywords"]
            )
        )


class ValidateTests(unittest.TestCase):
    def test_valid_non_seo_listing_passes_and_exposes_display_data(self):
        listing = valid_listing()

        validation = validate_basic_listing(listing)

        self.assertEqual(validation["status"], "passed")
        self.assertEqual(validation["mode"], "non_seo")
        self.assertEqual(
            validation["displayData"]["listing_title"],
            listing["recommendedTitle"],
        )

    def test_non_seo_listing_uses_the_same_deterministic_length_gate(self):
        listing = valid_listing()
        listing["recommendedTitle"] = "x" * 76
        listing["itemHighlight"] = "x" * 126
        listing["bullets"][0] = "x" * 501
        listing["searchTerms"] = "x" * 251
        listing["description"] = "x" * 2001

        validation = validate_basic_listing(listing, revision_count=0)

        self.assertEqual(validation["status"], "failed")
        self.assertEqual(validation["error"]["code"], "listing_constraints_invalid")
        self.assertEqual(
            validation["failedChecks"],
            [
                "title_too_long",
                "item_highlight_too_long",
                "bullet_too_long",
                "search_terms_too_large",
                "description_too_long",
            ],
        )

    def test_non_seo_listing_stops_after_two_failed_revisions(self):
        listing = valid_listing()
        listing["recommendedTitle"] = "x" * 76

        validation = validate_basic_listing(listing, revision_count=2)

        self.assertEqual(validation["status"], "failed")
        self.assertEqual(validation["error"]["code"], "listing_constraints_failed")
        self.assertFalse(validation["error"]["retryable"])

    def test_validate_cli_without_plan_runs_non_seo_hard_gate(self):
        listing = valid_listing()
        listing["itemHighlight"] = "x" * 126
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            listing_path = root / "listing-draft.json"
            validation_path = root / "validation.json"
            listing_path.write_text(json.dumps(listing), encoding="utf-8")
            stdout = io.StringIO()
            stderr = io.StringIO()

            with redirect_stdout(stdout), redirect_stderr(stderr):
                exit_code = main(
                    [
                        "validate",
                        "--listing",
                        str(listing_path),
                        "--output",
                        str(validation_path),
                    ]
                )

            payload = json.loads(stdout.getvalue())
            validation = json.loads(validation_path.read_text(encoding="utf-8"))
            self.assertEqual(exit_code, 1)
            self.assertEqual(payload["status"], "failed")
            self.assertIn("item_highlight_too_long", validation["failedChecks"])
            self.assertEqual(stderr.getvalue(), "")

    def test_valid_listing_passes_and_records_bullet_coverage(self):
        plan = small_plan()
        validation = validate_listing(plan, valid_listing(plan))
        self.assertEqual(validation["status"], "passed")
        self.assertEqual(validation["checks"]["title"]["codePoints"], 50)
        self.assertEqual(len(validation["bulletCoverage"]), 5)
        self.assertTrue(all(item["bulletIndexes"] for item in validation["bulletCoverage"]))

    def test_non_media_title_over_75_code_points_fails(self):
        plan = small_plan()
        listing = valid_listing(plan)
        listing["recommendedTitle"] = "x" * 76
        validation = validate_listing(plan, listing)
        self.assertEqual(validation["status"], "failed")
        self.assertIn("title_too_long", validation["failedChecks"])

    def test_media_category_does_not_claim_unified_75_limit(self):
        plan = small_plan()
        listing = valid_listing(plan)
        listing["notes"]["isMediaCategory"] = True
        listing["recommendedTitle"] = "x" * 76
        validation = validate_listing(plan, listing)
        self.assertEqual(validation["status"], "passed")
        self.assertEqual(validation["checks"]["title"]["policy"], "media_category_specific")

    def test_requires_exact_phrase_not_substring_or_cross_bullet(self):
        plan = small_plan()
        listing = valid_listing(plan)
        listing["bullets"] = [
            "Gaming comfort for daily seating.",
            "A wheelchair-inspired silhouette is not the target phrase.",
            "Ergonomic chair with lumbar support.",
            "Adjustable armrests support a home office setup.",
            "Chair seating for work.",
        ]
        validation = validate_listing(plan, listing)
        self.assertEqual(validation["status"], "failed")
        self.assertIn("gaming chair", validation["checks"]["bullets"]["missingKeywords"])

    def test_rejects_wrong_bullet_count_and_over_500_code_points(self):
        plan = small_plan()
        listing = valid_listing(plan)
        listing["bullets"] = listing["bullets"][:4]
        validation = validate_listing(plan, listing)
        self.assertIn("bullet_count_invalid", validation["failedChecks"])

        listing = valid_listing(plan)
        listing["bullets"][4] = "x" * 501
        validation = validate_listing(plan, listing)
        self.assertIn("bullet_too_long", validation["failedChecks"])

    def test_rejects_search_terms_that_differ_from_plan_or_exceed_budget(self):
        plan = small_plan()
        listing = valid_listing(plan)
        listing["searchTerms"] = "home office chair gaming chair"
        validation = validate_listing(plan, listing)
        self.assertIn("search_terms_order_mismatch", validation["failedChecks"])

        listing = valid_listing(plan)
        listing["searchTerms"] = "x" * 251
        validation = validate_listing(plan, listing)
        self.assertIn("search_terms_too_large", validation["failedChecks"])

    def test_failed_final_revision_does_not_replace_existing_listing(self):
        plan = small_plan()
        listing = valid_listing(plan)
        listing["recommendedTitle"] = "x" * 76
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            validation_path = root / "validation.json"
            commit_path = root / "listing.json"
            existing = {"recommendedTitle": "existing valid listing"}
            commit_path.write_text(json.dumps(existing), encoding="utf-8")

            result = validate_and_commit(
                plan,
                listing,
                validation_path=validation_path,
                commit_path=commit_path,
                revision_count=2,
                checked_at="2026-07-27T00:00:00Z",
            )

            self.assertEqual(result["status"], "failed")
            self.assertEqual(result["error"]["code"], "seo_constraints_failed")
            self.assertEqual(json.loads(commit_path.read_text(encoding="utf-8")), existing)
            self.assertEqual(
                json.loads(validation_path.read_text(encoding="utf-8"))["error"]["code"],
                "seo_constraints_failed",
            )

    def test_passed_validation_commits_atomically_with_seo_evidence(self):
        plan = small_plan()
        listing = valid_listing(plan)
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            validation_path = root / "stage-b" / "validation.json"
            commit_path = root / "listing.json"
            result = validate_and_commit(
                plan,
                listing,
                validation_path=validation_path,
                commit_path=commit_path,
                revision_count=1,
                checked_at="2026-07-27T00:00:00Z",
            )
            committed = json.loads(commit_path.read_text(encoding="utf-8"))
            self.assertEqual(result["status"], "passed")
            self.assertEqual(committed["seo"]["schemaVersion"], "amazon-listing-seo/v1")
            self.assertEqual(committed["seo"]["validation"]["status"], "passed")
            self.assertEqual(committed["searchTerms"], plan["searchTerms"])
            self.assertFalse(any(path.suffix == ".tmp" for path in root.rglob("*")))

    def test_atomic_replace_error_keeps_existing_file_and_cleans_temp(self):
        plan = small_plan()
        listing = valid_listing(plan)
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            validation_path = root / "validation.json"
            commit_path = root / "listing.json"
            existing_text = '{"recommendedTitle":"keep me"}\n'
            commit_path.write_text(existing_text, encoding="utf-8")
            real_replace = os.replace

            def fail_commit(source, target):
                if Path(target) == commit_path:
                    raise OSError("simulated replace failure")
                return real_replace(source, target)

            with mock.patch("listing_seo_contract.os.replace", side_effect=fail_commit):
                with self.assertRaises(ContractError) as caught:
                    validate_and_commit(
                        plan,
                        listing,
                        validation_path=validation_path,
                        commit_path=commit_path,
                    )
            self.assertEqual(caught.exception.code, "listing_commit_failed")
            self.assertEqual(commit_path.read_text(encoding="utf-8"), existing_text)
            self.assertFalse(any(path.suffix == ".tmp" for path in root.rglob("*")))


class EndToEndFixtureTests(unittest.TestCase):
    def load_fixture(self, name):
        return json.loads((FIXTURE_DIR / name).read_text(encoding="utf-8"))

    def run_cli(self, arguments):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            exit_code = main(arguments)
        return exit_code, json.loads(stdout.getvalue()), stderr.getvalue()

    def test_fixtures_cover_required_cases_without_sensitive_fields(self):
        source = self.load_fixture("sellersprite-keywords.json")
        eligibility = self.load_fixture("keyword-eligibility.json")
        decisions = eligibility["decisions"]
        eligible = [
            decision
            for decision in decisions
            if decision["disposition"] == "eligible"
        ]
        source_text = json.dumps(source, ensure_ascii=False).casefold()

        self.assertGreaterEqual(len(eligible), 25)
        self.assertIn("gaming-chair", source_text)
        self.assertTrue(
            any(
                "monthlySearchVolume" not in item
                for item in source["items"]
            )
        )
        self.assertTrue(
            any(
                decision.get("reason") == "irrelevant_to_product"
                for decision in decisions
            )
        )
        self.assertTrue(
            any(
                decision.get("reason") == "trademark_or_brand_risk"
                for decision in decisions
            )
        )
        eligible_volumes = [
            item["monthlySearchVolume"]
            for item in source["items"]
            if item.get("keyword") in {
                decision["keyword"]
                for decision in eligible
            }
            and "monthlySearchVolume" in item
        ]
        self.assertLess(len(set(eligible_volumes)), len(eligible_volumes))
        for forbidden in (
            "api_key",
            "apikey",
            "authorization",
            "cookie",
            "password",
            "secret",
            "session",
            "token",
        ):
            self.assertNotIn(forbidden, source_text)

    def test_explicit_csv_and_json_import_fixtures(self):
        csv_dataset = parse_csv_import(
            (FIXTURE_DIR / "import-keywords.csv").read_text(encoding="utf-8"),
            provider="helium10-export",
            marketplace="US",
            data_month="202607",
            keyword_column="Keyword",
            volume_column="Monthly Volume",
            fetched_at="2026-07-27T00:00:00Z",
        )
        json_dataset = normalize_import_rows(
            self.load_fixture("import-keywords.json")["items"],
            provider="jungle-scout-export",
            marketplace="US",
            data_month="202607",
            keyword_column="phrase",
            volume_column="monthly",
            fetched_at="2026-07-27T00:00:00Z",
        )

        self.assertEqual(csv_dataset["items"][0]["monthlySearchVolume"], 50000)
        self.assertEqual(json_dataset["items"][1]["keyword"], "ergonomic gaming chair")
        self.assertNotIn("monthlySearchVolume", csv_dataset["items"][-1])
        self.assertNotIn("monthlySearchVolume", json_dataset["items"][-1])

    def test_fixture_pipeline_normalize_plan_validate_and_commit(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            task_root = Path(temp_dir)
            stage_b = task_root / "stage-b"
            stage_b.mkdir()
            source_path = FIXTURE_DIR / "sellersprite-keywords.json"
            eligibility_path = FIXTURE_DIR / "keyword-eligibility.json"
            dataset_path = stage_b / "keyword-dataset.json"
            plan_path = stage_b / "keyword-plan.json"
            draft_path = stage_b / "listing-draft.json"
            validation_path = stage_b / "validation.json"
            commit_path = task_root / "listing.json"

            exit_code, status, stderr = self.run_cli(
                [
                    "normalize",
                    "--input",
                    str(source_path),
                    "--format",
                    "sellersprite-json",
                    "--output",
                    str(dataset_path),
                    "--fetched-at",
                    "2026-07-27T00:00:00Z",
                ]
            )
            self.assertEqual(exit_code, 0)
            self.assertEqual(status["status"], "success")
            self.assertEqual(stderr, "")

            exit_code, status, stderr = self.run_cli(
                [
                    "plan",
                    "--dataset",
                    str(dataset_path),
                    "--eligibility",
                    str(eligibility_path),
                    "--output",
                    str(plan_path),
                ]
            )
            self.assertEqual(exit_code, 0)
            self.assertEqual(status["topKeywordCount"], 20)
            self.assertEqual(stderr, "")

            plan = json.loads(plan_path.read_text(encoding="utf-8"))
            draft = self.load_fixture("listing-draft.json")
            draft["searchTerms"] = plan["searchTerms"]
            draft_path.write_text(
                json.dumps(draft, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

            exit_code, status, stderr = self.run_cli(
                [
                    "validate",
                    "--plan",
                    str(plan_path),
                    "--listing",
                    str(draft_path),
                    "--output",
                    str(validation_path),
                    "--commit",
                    str(commit_path),
                    "--revision-count",
                    "1",
                    "--checked-at",
                    "2026-07-27T00:00:00Z",
                ]
            )
            self.assertEqual(exit_code, 0)
            self.assertEqual(status["status"], "passed")
            self.assertEqual(stderr, "")

            committed = json.loads(commit_path.read_text(encoding="utf-8"))
            validation = json.loads(validation_path.read_text(encoding="utf-8"))
            top_volumes = [
                item["monthlySearchVolume"]
                for item in plan["topKeywords"]
            ]
            search_volumes = [
                item["monthlySearchVolume"]
                for item in plan["searchTermKeywords"]
            ]

            self.assertEqual(top_volumes, sorted(top_volumes, reverse=True))
            self.assertLessEqual(len(committed["recommendedTitle"]), 75)
            self.assertEqual(
                len(validation["bulletCoverage"]),
                len(plan["topKeywords"]),
            )
            self.assertTrue(
                all(item["bulletIndexes"] for item in validation["bulletCoverage"])
            )
            self.assertEqual(search_volumes, sorted(search_volumes, reverse=True))
            self.assertLessEqual(len(committed["searchTerms"].encode("utf-8")), 250)
            self.assertEqual(
                committed["seo"]["validation"]["displayData"],
                validation["displayData"],
            )
            self.assertEqual(
                validation["displayData"]["listing_title"],
                committed["recommendedTitle"],
            )
            self.assertEqual(
                validation["displayData"]["listing_bullets"],
                "\n".join(committed["bullets"]),
            )

    def test_missing_source_cli_is_stable_and_does_not_leak_absolute_path(self):
        missing_path = "/private/customer/secret-keywords.json"
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = Path(temp_dir) / "keyword-dataset.json"
            exit_code, payload, stderr = self.run_cli(
                [
                    "normalize",
                    "--input",
                    missing_path,
                    "--format",
                    "sellersprite-json",
                    "--output",
                    str(output_path),
                ]
            )
        rendered = json.dumps(payload, ensure_ascii=False)
        self.assertEqual(exit_code, 1)
        self.assertEqual(payload["error"]["code"], "keyword_source_unavailable")
        self.assertNotIn(missing_path, rendered)
        self.assertEqual(stderr, "")

    def test_failure_variants_preserve_existing_listing(self):
        source = self.load_fixture("sellersprite-keywords.json")
        dataset = normalize_sellersprite_payload(
            source,
            fetched_at="2026-07-27T00:00:00Z",
        )
        eligibility = self.load_fixture("keyword-eligibility.json")
        plan = plan_keywords(dataset, eligibility)
        draft = self.load_fixture("listing-draft.json")
        draft["searchTerms"] = plan["searchTerms"]

        incomplete = dict(eligibility)
        incomplete["decisions"] = incomplete["decisions"][:-1]
        with self.assertRaises(ContractError) as caught:
            plan_keywords(dataset, incomplete)
        self.assertEqual(caught.exception.code, "keyword_eligibility_incomplete")

        failure_variants = {}
        overlong_title = json.loads(json.dumps(draft))
        overlong_title["recommendedTitle"] = "x" * 76
        failure_variants["title_too_long"] = overlong_title

        missing_keyword = json.loads(json.dumps(draft))
        missing_keyword["bullets"] = [
            bullet.replace("high back desk chair", "desk seating")
            for bullet in missing_keyword["bullets"]
        ]
        failure_variants["bullet_keyword_coverage_missing"] = missing_keyword

        changed_order = json.loads(json.dumps(draft))
        changed_order["searchTerms"] = " ".join(
            reversed(plan["searchTerms"].split())
        )
        failure_variants["search_terms_order_mismatch"] = changed_order

        for expected_check, invalid_draft in failure_variants.items():
            with self.subTest(expected_check=expected_check):
                with tempfile.TemporaryDirectory() as temp_dir:
                    root = Path(temp_dir)
                    validation_path = root / "stage-b" / "validation.json"
                    commit_path = root / "listing.json"
                    existing = {
                        "recommendedTitle": "previous valid listing",
                        "seo": {"validation": {"status": "passed"}},
                    }
                    commit_path.write_text(
                        json.dumps(existing),
                        encoding="utf-8",
                    )
                    validation = validate_and_commit(
                        plan,
                        invalid_draft,
                        validation_path=validation_path,
                        commit_path=commit_path,
                        revision_count=2,
                        checked_at="2026-07-27T00:00:00Z",
                    )
                    self.assertEqual(validation["status"], "failed")
                    self.assertIn(expected_check, validation["failedChecks"])
                    self.assertEqual(
                        validation["error"]["code"],
                        "seo_constraints_failed",
                    )
                    self.assertEqual(
                        json.loads(commit_path.read_text(encoding="utf-8")),
                        existing,
                    )

    def test_workspace_rollback_restores_old_listing_and_keeps_diagnostics(self):
        source = self.load_fixture("sellersprite-keywords.json")
        dataset = normalize_sellersprite_payload(
            source,
            fetched_at="2026-07-27T00:00:00Z",
        )
        plan = plan_keywords(
            dataset,
            self.load_fixture("keyword-eligibility.json"),
        )
        draft = self.load_fixture("listing-draft.json")
        draft["searchTerms"] = plan["searchTerms"]

        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            stage_b = root / "stage-b"
            backup_dir = root / "backup"
            stage_b.mkdir()
            backup_dir.mkdir()
            listing_path = root / "listing.json"
            backup_path = backup_dir / "listing.json"
            old_listing = {
                key: draft[key]
                for key in (
                    "brand",
                    "titles",
                    "recommendedTitle",
                    "itemHighlight",
                    "bullets",
                    "searchTerms",
                    "description",
                    "notes",
                )
            }
            listing_path.write_text(
                json.dumps(old_listing, ensure_ascii=False),
                encoding="utf-8",
            )
            backup_path.write_text(
                listing_path.read_text(encoding="utf-8"),
                encoding="utf-8",
            )

            validation = validate_and_commit(
                plan,
                draft,
                validation_path=stage_b / "validation.json",
                commit_path=listing_path,
                revision_count=1,
                checked_at="2026-07-27T00:00:00Z",
            )
            self.assertEqual(validation["status"], "passed")
            self.assertIn(
                "seo",
                json.loads(listing_path.read_text(encoding="utf-8")),
            )

            os.replace(backup_path, listing_path)
            restored = json.loads(listing_path.read_text(encoding="utf-8"))
            self.assertEqual(restored, old_listing)
            self.assertNotIn("seo", restored)
            self.assertTrue((stage_b / "validation.json").exists())
            self.assertEqual(
                json.loads(
                    (stage_b / "validation.json").read_text(encoding="utf-8")
                )["status"],
                "passed",
            )


if __name__ == "__main__":
    unittest.main()

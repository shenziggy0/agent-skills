#!/usr/bin/env python3
"""Deterministic Amazon Listing SEO dataset, planning, and validation contract."""

import argparse
import csv
from datetime import datetime, timezone
import io
import json
import math
import os
from pathlib import Path
import re
import tempfile
import unicodedata


DATASET_SCHEMA = "amazon-keyword-dataset/v1"
ELIGIBILITY_SCHEMA = "amazon-keyword-eligibility/v1"
PLAN_SCHEMA = "amazon-listing-keyword-plan/v1"
SEO_SCHEMA = "amazon-listing-seo/v1"
VALIDATION_SCHEMA = "amazon-listing-seo-validation/v1"
TITLE_LIMIT = 75
ITEM_HIGHLIGHT_LIMIT = 125
BULLET_LIMIT = 500
SEARCH_TERMS_BYTE_LIMIT = 250
DESCRIPTION_LIMIT = 2000
MAX_REVISION_COUNT = 2

SENSITIVE_KEY_PARTS = {
    "apikey",
    "authorization",
    "cookie",
    "password",
    "passwd",
    "secret",
    "secretkey",
    "session",
    "sessionid",
    "token",
}
ALLOWED_EXCLUSION_REASONS = {
    "irrelevant_to_product",
    "market_or_language_mismatch",
    "trademark_or_brand_risk",
    "prohibited_unverified_claim",
    "policy_restricted",
    "duplicate",
}
ALLOWED_TITLE_OMISSION_REASONS = {
    "char_budget",
    "policy_conflict",
    "required_fact_conflict",
    "readability_conflict",
}


class ContractError(Exception):
    def __init__(self, code, message, next_action, details=None, retryable=False):
        super().__init__(message)
        self.code = code
        self.message = message
        self.next_action = next_action
        self.details = details or {}
        self.retryable = retryable

    def as_dict(self):
        result = {
            "code": self.code,
            "message": self.message,
            "nextAction": self.next_action,
            "retryable": self.retryable,
        }
        if self.details:
            result["details"] = self.details
        return result


class SafeArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        raise ContractError(
            "invalid_cli_argument",
            "命令参数不完整或无效",
            "检查子命令及必填参数后重试",
            {"argumentError": message},
        )


def utc_now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _text(value):
    return value.strip() if isinstance(value, str) else ""


def _normalized_key(value):
    return re.sub(r"[^a-z0-9]", "", str(value).lower())


def _find_sensitive_paths(value, path=()):
    matches = []
    if isinstance(value, dict):
        for key, child in value.items():
            normalized = _normalized_key(key)
            if normalized in SENSITIVE_KEY_PARTS or any(
                part in normalized
                for part in ("password", "passwd", "cookie", "secretkey", "apikey", "authorization")
            ):
                matches.append(".".join(path + (str(key),)))
                continue
            matches.extend(_find_sensitive_paths(child, path + (str(key),)))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            matches.extend(_find_sensitive_paths(child, path + (str(index),)))
    return matches


def reject_sensitive_fields(value):
    matches = _find_sensitive_paths(value)
    if matches:
        raise ContractError(
            "sensitive_keyword_source_data",
            "关键词来源包含禁止落盘的敏感字段",
            "移除 API key、账号密码、Cookie、session 或 token 字段后重试",
            {"fields": matches[:20]},
        )


def normalize_keyword(value):
    normalized = unicodedata.normalize("NFKC", _text(value)).casefold()
    pieces = []
    for character in normalized:
        category = unicodedata.category(character)
        pieces.append(character if category.startswith(("L", "N")) else " ")
    return " ".join("".join(pieces).split())


def phrase_in_text(keyword, text):
    normalized_keyword = normalize_keyword(keyword)
    normalized_text = normalize_keyword(text)
    if not normalized_keyword or not normalized_text:
        return False
    return " {} ".format(normalized_keyword) in " {} ".format(normalized_text)


def _parse_volume(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str):
        raw = value.strip().replace(",", "").replace("，", "")
        if not raw:
            return None
        try:
            number = float(raw)
        except ValueError:
            return None
    else:
        return None
    if not math.isfinite(number) or number < 0:
        return None
    return int(number) if number.is_integer() else number


def _normalize_month(value):
    raw = _text(value).replace("-", "")
    if not raw:
        raise ContractError(
            "keyword_period_missing",
            "关键词数据缺少数据月份",
            "提供 YYYYMM 格式的数据月份后重试",
        )
    if not re.fullmatch(r"\d{6}", raw):
        raise ContractError(
            "keyword_dataset_invalid",
            "关键词数据月份格式无效",
            "使用 YYYYMM 或 YYYY-MM 格式的数据月份",
            {"field": "dataMonth"},
        )
    month = int(raw[4:])
    if month < 1 or month > 12:
        raise ContractError(
            "keyword_dataset_invalid",
            "关键词数据月份超出有效范围",
            "提供 01 到 12 之间的月份",
            {"field": "dataMonth"},
        )
    return raw


def _require_source_metadata(provider, marketplace, data_month):
    provider_value = _text(provider)
    marketplace_value = _text(marketplace).upper()
    if not provider_value:
        raise ContractError(
            "keyword_dataset_invalid",
            "关键词数据缺少 provider",
            "显式提供真实关键词数据来源",
            {"field": "provider"},
        )
    if not marketplace_value:
        raise ContractError(
            "keyword_dataset_invalid",
            "关键词数据缺少 marketplace",
            "显式提供 Amazon 目标市场",
            {"field": "marketplace"},
        )
    return provider_value, marketplace_value, _normalize_month(data_month)


def _normalize_row(keyword_value, volume_value, source_rank, inherited_missing=None):
    keyword = _text(keyword_value)
    if not keyword:
        return None
    missing_fields = [
        field
        for field in (inherited_missing or [])
        if isinstance(field, str) and field
    ]
    issues = []
    volume = _parse_volume(volume_value)
    if volume is None:
        if "monthlySearchVolume" not in missing_fields:
            missing_fields.append("monthlySearchVolume")
        if volume_value is None or _text(volume_value) == "":
            issues.append("missing_monthly_search_volume")
        else:
            issues.append("invalid_monthly_search_volume")
    item = {
        "keyword": keyword,
        "sourceRank": source_rank,
        "missingFields": missing_fields,
    }
    if volume is not None:
        item["monthlySearchVolume"] = volume
    if issues:
        item["issues"] = issues
    return item


def _safe_query_summary(query):
    query = query if isinstance(query, dict) else {}
    keywords = query.get("seedKeywords", query.get("keywords", []))
    if isinstance(keywords, str):
        keywords = [part.strip() for part in re.split(r"[,，\n]", keywords) if part.strip()]
    elif isinstance(keywords, list):
        keywords = [_text(item) for item in keywords if _text(item)]
    else:
        keywords = []
    summary = {"seedKeywords": keywords[:50]}
    filters = query.get("filters")
    if isinstance(filters, dict):
        safe_filters = {}
        for key, value in filters.items():
            if isinstance(value, (str, int, float, bool)) and not _find_sensitive_paths({key: value}):
                safe_filters[str(key)] = value
        if safe_filters:
            summary["filters"] = safe_filters
    return summary


def _build_dataset(provider, marketplace, data_month, rows, fetched_at=None, query=None, warnings=None):
    provider_value, marketplace_value, month_value = _require_source_metadata(
        provider, marketplace, data_month
    )
    items = [item for item in rows if item is not None]
    if not items:
        raise ContractError(
            "keyword_source_unavailable",
            "关键词来源没有可处理的关键词记录",
            "检查数据源查询或导入文件后重试",
        )
    return {
        "schemaVersion": DATASET_SCHEMA,
        "source": {
            "provider": provider_value,
            "marketplace": marketplace_value,
            "dataMonth": month_value,
            "fetchedAt": fetched_at or utc_now(),
            "query": _safe_query_summary(query),
        },
        "items": items,
        "warnings": list(warnings or []),
    }


def normalize_sellersprite_payload(payload, fetched_at=None):
    if not isinstance(payload, dict):
        raise ContractError(
            "keyword_dataset_invalid",
            "Sellersprite 输入必须是 JSON object",
            "提供 sellersprite-product-selection-data 的标准 JSON 输出",
        )
    reject_sensitive_fields(payload)
    if payload.get("source") != "sellersprite":
        raise ContractError(
            "keyword_dataset_invalid",
            "输入不是 Sellersprite 标准输出",
            "确认 source 为 sellersprite 或改用显式 import 格式",
            {"field": "source"},
        )
    if payload.get("status") not in {"success", "partial_success"}:
        raise ContractError(
            "keyword_source_unavailable",
            "Sellersprite 数据源未返回可用结果",
            "按上游 status 与 nextAction 修复认证、限流或网络问题后重试",
            {"sourceStatus": payload.get("status", "unknown")},
        )
    query = payload.get("query") if isinstance(payload.get("query"), dict) else {}
    marketplace = query.get("marketplace")
    data_month = query.get("month")
    source_items = payload.get("items")
    if not isinstance(source_items, list):
        raise ContractError(
            "keyword_dataset_invalid",
            "Sellersprite 输出缺少 items[]",
            "检查 sellersprite-product-selection-data 输出契约",
            {"field": "items"},
        )
    normalized_rows = []
    for index, row in enumerate(source_items):
        if not isinstance(row, dict):
            continue
        normalized_rows.append(
            _normalize_row(
                row.get("keyword"),
                row.get("monthlySearchVolume"),
                index + 1,
                row.get("missingFields"),
            )
        )
    warning_count = len(payload.get("warnings", [])) if isinstance(payload.get("warnings"), list) else 0
    warnings = ["source_returned_warnings"] if warning_count else []
    return _build_dataset(
        "sellersprite",
        marketplace,
        data_month,
        normalized_rows,
        fetched_at=fetched_at,
        query=query,
        warnings=warnings,
    )


def normalize_import_rows(
    rows,
    provider,
    marketplace,
    data_month,
    keyword_column,
    volume_column,
    fetched_at=None,
    query=None,
):
    if not isinstance(rows, list) or not rows:
        raise ContractError(
            "keyword_source_unavailable",
            "导入文件没有数据行",
            "提供至少一条关键词记录",
        )
    reject_sensitive_fields(rows)
    keyword_column = _text(keyword_column)
    volume_column = _text(volume_column)
    if not keyword_column or not volume_column:
        raise ContractError(
            "keyword_dataset_invalid",
            "导入文件缺少显式列映射",
            "提供关键词列名和月搜索量列名",
        )
    dictionaries = [row for row in rows if isinstance(row, dict)]
    available_fields = set()
    for row in dictionaries:
        available_fields.update(str(key) for key in row)
    missing_columns = [
        column
        for column in (keyword_column, volume_column)
        if column not in available_fields
    ]
    if missing_columns:
        raise ContractError(
            "keyword_dataset_invalid",
            "导入文件不包含指定列",
            "检查显式列映射后重试",
            {"missingColumns": missing_columns},
        )
    normalized_rows = [
        _normalize_row(
            row.get(keyword_column),
            row.get(volume_column),
            index + 1,
        )
        for index, row in enumerate(dictionaries)
    ]
    return _build_dataset(
        provider,
        marketplace,
        data_month,
        normalized_rows,
        fetched_at=fetched_at,
        query=query,
    )


def parse_csv_import(
    content,
    provider,
    marketplace,
    data_month,
    keyword_column,
    volume_column,
    fetched_at=None,
):
    try:
        reader = csv.DictReader(io.StringIO(content))
        rows = list(reader)
    except csv.Error as error:
        raise ContractError(
            "keyword_dataset_invalid",
            "CSV 无法解析",
            "检查 CSV 引号、换行和 UTF-8 编码",
            {"line": getattr(error, "line_num", None)},
        )
    if not reader.fieldnames:
        raise ContractError(
            "keyword_dataset_invalid",
            "CSV 缺少表头",
            "提供包含关键词列和月搜索量列的表头",
        )
    return normalize_import_rows(
        rows,
        provider=provider,
        marketplace=marketplace,
        data_month=data_month,
        keyword_column=keyword_column,
        volume_column=volume_column,
        fetched_at=fetched_at,
    )


def _candidate_sort_key(item):
    return (
        -item["monthlySearchVolume"],
        item["sourceRank"],
        item["normalizedKeyword"],
    )


def _validate_dataset(dataset):
    if not isinstance(dataset, dict) or dataset.get("schemaVersion") != DATASET_SCHEMA:
        raise ContractError(
            "keyword_dataset_invalid",
            "关键词数据集 schemaVersion 无效",
            "先运行 normalize 生成 amazon-keyword-dataset/v1",
        )
    reject_sensitive_fields(dataset)
    source = dataset.get("source")
    if not isinstance(source, dict):
        raise ContractError(
            "keyword_dataset_invalid",
            "关键词数据集缺少 source",
            "重新运行 normalize",
        )
    _require_source_metadata(
        source.get("provider"),
        source.get("marketplace"),
        source.get("dataMonth"),
    )
    if not isinstance(dataset.get("items"), list):
        raise ContractError(
            "keyword_dataset_invalid",
            "关键词数据集缺少 items[]",
            "重新运行 normalize",
        )


def _eligibility_map(eligibility, valid_keywords):
    if not isinstance(eligibility, dict) or eligibility.get("schemaVersion") != ELIGIBILITY_SCHEMA:
        raise ContractError(
            "keyword_eligibility_incomplete",
            "关键词合格性文件 schemaVersion 无效",
            "提供 amazon-keyword-eligibility/v1 decisions",
        )
    reject_sensitive_fields(eligibility)
    decisions = eligibility.get("decisions")
    if not isinstance(decisions, list):
        raise ContractError(
            "keyword_eligibility_incomplete",
            "关键词合格性文件缺少 decisions[]",
            "为每个有效去重关键词提供 disposition",
        )
    result = {}
    unknown = []
    for decision in decisions:
        if not isinstance(decision, dict):
            continue
        normalized = normalize_keyword(decision.get("keyword"))
        if not normalized:
            continue
        if normalized not in valid_keywords:
            unknown.append(_text(decision.get("keyword")))
            continue
        disposition = decision.get("disposition")
        if disposition not in {"eligible", "excluded"}:
            raise ContractError(
                "keyword_eligibility_incomplete",
                "关键词 disposition 无效",
                "使用 eligible 或 excluded",
                {"keyword": valid_keywords[normalized]["keyword"]},
            )
        reason = decision.get("reason")
        if disposition == "excluded" and reason not in ALLOWED_EXCLUSION_REASONS:
            raise ContractError(
                "keyword_eligibility_incomplete",
                "排除关键词缺少稳定原因",
                "使用文档允许的 exclusion reason",
                {"keyword": valid_keywords[normalized]["keyword"]},
            )
        normalized_decision = {"disposition": disposition}
        if reason:
            normalized_decision["reason"] = reason
        existing = result.get(normalized)
        if existing and existing != normalized_decision:
            raise ContractError(
                "keyword_eligibility_incomplete",
                "同一规范化关键词存在冲突 decision",
                "合并重复词并保留唯一 disposition",
                {"keyword": valid_keywords[normalized]["keyword"]},
            )
        result[normalized] = normalized_decision
    if unknown:
        raise ContractError(
            "keyword_eligibility_incomplete",
            "合格性文件包含来源中不存在的关键词",
            "只为当前数据集中的关键词提供 decision",
            {"unknownKeywords": unknown[:50]},
        )
    missing = [
        candidate["keyword"]
        for normalized, candidate in valid_keywords.items()
        if normalized not in result
    ]
    if missing:
        raise ContractError(
            "keyword_eligibility_incomplete",
            "部分有效关键词缺少合格性 decision",
            "结合商品事实与政策补齐每个关键词的 disposition",
            {"missingKeywords": missing[:100]},
        )
    return result


def plan_keywords(dataset, eligibility):
    _validate_dataset(dataset)
    groups = {}
    excluded_keywords = []
    warnings = list(dataset.get("warnings", []))
    for index, item in enumerate(dataset["items"]):
        if not isinstance(item, dict):
            continue
        keyword = _text(item.get("keyword"))
        normalized = normalize_keyword(keyword)
        volume = _parse_volume(item.get("monthlySearchVolume"))
        source_rank = item.get("sourceRank")
        if not isinstance(source_rank, int) or source_rank < 1:
            source_rank = index + 1
        if not keyword or not normalized:
            excluded_keywords.append(
                {
                    "keyword": keyword or "(missing keyword)",
                    "reason": "missing_keyword",
                    "sourceRank": source_rank,
                }
            )
            continue
        if volume is None:
            excluded_keywords.append(
                {
                    "keyword": keyword,
                    "normalizedKeyword": normalized,
                    "reason": "missing_monthly_search_volume",
                    "sourceRank": source_rank,
                }
            )
            continue
        record = {
            "keyword": keyword,
            "normalizedKeyword": normalized,
            "monthlySearchVolume": volume,
            "sourceRank": source_rank,
        }
        groups.setdefault(normalized, []).append(record)
    if not groups:
        raise ContractError(
            "no_eligible_keywords",
            "没有带有效月搜索量的关键词",
            "补充关键词和月搜索量后重新规划",
        )

    representatives = {}
    duplicate_conflict = False
    for normalized, records in groups.items():
        records.sort(key=_candidate_sort_key)
        representatives[normalized] = records[0]
        volumes = {record["monthlySearchVolume"] for record in records}
        if len(volumes) > 1:
            duplicate_conflict = True
            representatives[normalized]["duplicateRecords"] = records[1:]
    if duplicate_conflict and "duplicate_volume_conflict" not in warnings:
        warnings.append("duplicate_volume_conflict")

    decisions = _eligibility_map(eligibility, representatives)
    eligible = []
    for normalized, candidate in representatives.items():
        decision = decisions[normalized]
        if decision["disposition"] == "eligible":
            eligible.append(candidate)
        else:
            excluded_keywords.append(
                dict(candidate, reason=decision["reason"])
            )
    eligible.sort(key=_candidate_sort_key)
    if not eligible:
        raise ContractError(
            "no_eligible_keywords",
            "相关性和合规过滤后没有可用关键词",
            "复核商品事实、市场与排除原因后重试",
        )

    top_keywords = [dict(item) for item in eligible[:20]]
    if len(top_keywords) < 20 and "insufficient_eligible_keywords" not in warnings:
        warnings.append("insufficient_eligible_keywords")

    search_term_keywords = []
    omitted_search_terms = []
    search_terms = ""
    for candidate in eligible:
        proposed = candidate["keyword"] if not search_terms else "{} {}".format(search_terms, candidate["keyword"])
        if len(proposed.encode("utf-8")) <= SEARCH_TERMS_BYTE_LIMIT:
            search_terms = proposed
            search_term_keywords.append(dict(candidate))
        else:
            omitted_search_terms.append(
                dict(candidate, reason="search_terms_byte_limit")
            )

    return {
        "schemaVersion": PLAN_SCHEMA,
        "source": dict(dataset["source"]),
        "eligibleKeywordCount": len(eligible),
        "topKeywords": top_keywords,
        "titleCandidateKeywords": [dict(item) for item in top_keywords],
        "searchTerms": search_terms,
        "searchTermKeywords": search_term_keywords,
        "omittedSearchTermKeywords": omitted_search_terms,
        "excludedKeywords": excluded_keywords,
        "warnings": warnings,
    }


def _append_failed(failed, code):
    if code not in failed:
        failed.append(code)


def _sorted_keyword_evidence(items):
    if not isinstance(items, list):
        return False
    previous_key = None
    for item in items:
        if not isinstance(item, dict):
            return False
        volume = _parse_volume(item.get("monthlySearchVolume"))
        rank = item.get("sourceRank")
        normalized = item.get("normalizedKeyword") or normalize_keyword(item.get("keyword"))
        if volume is None or not isinstance(rank, int) or not normalized:
            return False
        current_key = (-volume, rank, normalized)
        if previous_key is not None and current_key < previous_key:
            return False
        previous_key = current_key
    return True


def _title_omission_allowed(listing, keyword):
    decisions = listing.get("titleKeywordDecisions")
    if not isinstance(decisions, list):
        return False
    normalized = normalize_keyword(keyword)
    for decision in decisions:
        if not isinstance(decision, dict):
            continue
        if normalize_keyword(decision.get("keyword")) != normalized:
            continue
        return (
            decision.get("disposition") == "omitted"
            and decision.get("reason") in ALLOWED_TITLE_OMISSION_REASONS
        )
    return False


def _display_data(listing):
    return {
        "listing_title": listing.get("recommendedTitle", ""),
        "listing_item_highlight": listing.get("itemHighlight", ""),
        "listing_bullets": "\n".join(listing.get("bullets", []))
        if isinstance(listing.get("bullets"), list)
        else "",
        "listing_search_terms": listing.get("searchTerms", ""),
        "listing_description": listing.get("description", ""),
    }


def validate_basic_listing(listing, revision_count=0, checked_at=None):
    """Validate a non-SEO full Listing without requiring keyword-volume evidence."""
    if not isinstance(listing, dict):
        raise ContractError(
            "listing_draft_invalid",
            "Listing 草稿必须是 JSON object",
            "生成包含标题、Item Highlight、五点、Search Terms 和描述的草稿",
        )
    reject_sensitive_fields(listing)

    failed = []
    checks = {}
    notes = listing.get("notes") if isinstance(listing.get("notes"), dict) else {}
    is_media = notes.get("isMediaCategory") is True

    title = _text(listing.get("recommendedTitle"))
    title_check = {
        "passed": bool(title),
        "codePoints": len(title),
        "limit": None if is_media else TITLE_LIMIT,
        "policy": "media_category_specific" if is_media else "non_media_75",
    }
    if not title:
        _append_failed(failed, "title_missing")
    if not is_media and len(title) > TITLE_LIMIT:
        title_check["passed"] = False
        _append_failed(failed, "title_too_long")
    checks["title"] = title_check

    item_highlight = _text(listing.get("itemHighlight"))
    item_highlight_check = {
        "passed": bool(item_highlight),
        "codePoints": len(item_highlight),
        "limit": None if is_media else ITEM_HIGHLIGHT_LIMIT,
    }
    if not item_highlight:
        _append_failed(failed, "item_highlight_missing")
    if not is_media and len(item_highlight) > ITEM_HIGHLIGHT_LIMIT:
        item_highlight_check["passed"] = False
        _append_failed(failed, "item_highlight_too_long")
    checks["itemHighlight"] = item_highlight_check

    bullets = listing.get("bullets")
    bullet_list = bullets if isinstance(bullets, list) else []
    bullet_check = {
        "passed": True,
        "count": len(bullet_list),
        "lengths": [len(item) if isinstance(item, str) else 0 for item in bullet_list],
        "limitPerBullet": BULLET_LIMIT,
    }
    if len(bullet_list) != 5 or any(not _text(item) for item in bullet_list):
        bullet_check["passed"] = False
        _append_failed(failed, "bullet_count_invalid")
    if any(isinstance(item, str) and len(item) > BULLET_LIMIT for item in bullet_list):
        bullet_check["passed"] = False
        _append_failed(failed, "bullet_too_long")
    checks["bullets"] = bullet_check

    search_terms = listing.get("searchTerms")
    search_terms = search_terms if isinstance(search_terms, str) else ""
    search_bytes = len(search_terms.encode("utf-8"))
    search_check = {
        "passed": bool(_text(search_terms)),
        "utf8Bytes": search_bytes,
        "limit": SEARCH_TERMS_BYTE_LIMIT,
    }
    if not _text(search_terms):
        _append_failed(failed, "search_terms_missing")
    if search_bytes > SEARCH_TERMS_BYTE_LIMIT:
        search_check["passed"] = False
        _append_failed(failed, "search_terms_too_large")
    checks["searchTerms"] = search_check

    description = _text(listing.get("description"))
    description_check = {
        "passed": bool(description),
        "codePoints": len(description),
        "limit": DESCRIPTION_LIMIT,
    }
    if not description:
        _append_failed(failed, "description_missing")
    if len(description) > DESCRIPTION_LIMIT:
        description_check["passed"] = False
        _append_failed(failed, "description_too_long")
    checks["description"] = description_check

    display_data = _display_data(listing)
    supplied_display = listing.get("productInfoCardData")
    display_passed = supplied_display is None or supplied_display == display_data
    checks["displayConsistency"] = {"passed": display_passed}
    if not display_passed:
        _append_failed(failed, "display_data_mismatch")

    status = "passed" if not failed else "failed"
    validation = {
        "schemaVersion": VALIDATION_SCHEMA,
        "mode": "non_seo",
        "status": status,
        "checkedAt": checked_at or utc_now(),
        "revisionCount": revision_count,
        "checks": checks,
        "failedChecks": failed,
        "displayData": display_data,
    }
    if failed:
        is_final = revision_count >= MAX_REVISION_COUNT
        validation["error"] = {
            "code": "listing_constraints_failed" if is_final else "listing_constraints_invalid",
            "message": "Listing 内容硬约束未通过",
            "nextAction": (
                "按 failedChecks 修订文案后重新校验"
                if not is_final
                else "人工复核失败项和商品事实后重新开始 Listing 生成"
            ),
            "retryable": not is_final,
        }
    return validation


def validate_listing(plan, listing, revision_count=0, checked_at=None):
    failed = []
    checks = {}
    if not isinstance(plan, dict) or plan.get("schemaVersion") != PLAN_SCHEMA:
        raise ContractError(
            "keyword_dataset_invalid",
            "关键词计划 schemaVersion 无效",
            "重新运行 plan",
        )
    if not isinstance(listing, dict):
        raise ContractError(
            "keyword_dataset_invalid",
            "Listing 草稿必须是 JSON object",
            "生成包含标题、五点、Search Terms 和描述的草稿",
        )
    reject_sensitive_fields(plan)
    reject_sensitive_fields(listing)

    source = plan.get("source")
    source_valid = isinstance(source, dict)
    if source_valid:
        try:
            _require_source_metadata(
                source.get("provider"),
                source.get("marketplace"),
                source.get("dataMonth"),
            )
        except ContractError:
            source_valid = False
    checks["source"] = {"passed": source_valid}
    if not source_valid:
        _append_failed(failed, "source_evidence_invalid")

    top_keywords = plan.get("topKeywords")
    top_valid = (
        isinstance(top_keywords, list)
        and 0 < len(top_keywords) <= 20
        and _sorted_keyword_evidence(top_keywords)
    )
    checks["topKeywords"] = {
        "passed": top_valid,
        "count": len(top_keywords) if isinstance(top_keywords, list) else 0,
    }
    if not top_valid:
        _append_failed(failed, "top_keywords_order_invalid")
        top_keywords = top_keywords if isinstance(top_keywords, list) else []

    notes = listing.get("notes") if isinstance(listing.get("notes"), dict) else {}
    is_media = notes.get("isMediaCategory") is True
    title = _text(listing.get("recommendedTitle"))
    title_length = len(title)
    title_check = {
        "passed": bool(title),
        "codePoints": title_length,
        "policy": "media_category_specific" if is_media else "non_media_75",
    }
    if not title:
        _append_failed(failed, "title_missing")
    if not is_media and title_length > TITLE_LIMIT:
        title_check["passed"] = False
        _append_failed(failed, "title_too_long")
    title_keywords = []
    for candidate in top_keywords:
        if phrase_in_text(candidate.get("keyword"), title):
            title_keywords.append(dict(candidate))
    if not is_media and top_keywords:
        first_keyword = top_keywords[0].get("keyword")
        if not phrase_in_text(first_keyword, title) and not _title_omission_allowed(listing, first_keyword):
            title_check["passed"] = False
            _append_failed(failed, "title_keyword_priority")
    title_check["matchedKeywords"] = [
        item["keyword"] for item in title_keywords
    ]
    checks["title"] = title_check

    item_highlight = _text(listing.get("itemHighlight"))
    item_highlight_check = {
        "passed": bool(item_highlight),
        "codePoints": len(item_highlight),
    }
    if not item_highlight:
        _append_failed(failed, "item_highlight_missing")
    if not is_media and len(item_highlight) > ITEM_HIGHLIGHT_LIMIT:
        item_highlight_check["passed"] = False
        _append_failed(failed, "item_highlight_too_long")
    checks["itemHighlight"] = item_highlight_check

    bullets = listing.get("bullets")
    bullet_list = bullets if isinstance(bullets, list) else []
    bullet_check = {
        "passed": True,
        "count": len(bullet_list),
        "lengths": [
            len(item) if isinstance(item, str) else 0
            for item in bullet_list
        ],
        "missingKeywords": [],
    }
    if len(bullet_list) != 5 or any(not _text(item) for item in bullet_list):
        bullet_check["passed"] = False
        _append_failed(failed, "bullet_count_invalid")
    if any(
        isinstance(item, str) and len(item) > BULLET_LIMIT
        for item in bullet_list
    ):
        bullet_check["passed"] = False
        _append_failed(failed, "bullet_too_long")
    bullet_coverage = []
    for candidate in top_keywords:
        indexes = [
            index + 1
            for index, bullet in enumerate(bullet_list)
            if isinstance(bullet, str)
            and phrase_in_text(candidate.get("keyword"), bullet)
        ]
        coverage = dict(candidate)
        coverage["bulletIndexes"] = indexes
        bullet_coverage.append(coverage)
        if not indexes:
            bullet_check["missingKeywords"].append(candidate.get("keyword"))
    if bullet_check["missingKeywords"]:
        bullet_check["passed"] = False
        _append_failed(failed, "bullet_keyword_coverage_missing")
    checks["bullets"] = bullet_check

    planned_search_terms = _text(plan.get("searchTerms"))
    actual_search_terms = listing.get("searchTerms")
    if not isinstance(actual_search_terms, str):
        actual_search_terms = ""
    search_bytes = len(actual_search_terms.encode("utf-8"))
    search_evidence = plan.get("searchTermKeywords")
    evidence_valid = _sorted_keyword_evidence(search_evidence)
    expected_from_evidence = " ".join(
        item.get("keyword", "")
        for item in search_evidence
    ) if isinstance(search_evidence, list) else ""
    search_check = {
        "passed": True,
        "utf8Bytes": search_bytes,
        "limit": SEARCH_TERMS_BYTE_LIMIT,
        "evidenceOrderValid": evidence_valid,
    }
    if actual_search_terms != planned_search_terms or planned_search_terms != expected_from_evidence:
        search_check["passed"] = False
        _append_failed(failed, "search_terms_order_mismatch")
    if not evidence_valid:
        search_check["passed"] = False
        _append_failed(failed, "search_terms_evidence_invalid")
    if search_bytes > SEARCH_TERMS_BYTE_LIMIT:
        search_check["passed"] = False
        _append_failed(failed, "search_terms_too_large")
    checks["searchTerms"] = search_check

    description = _text(listing.get("description"))
    checks["description"] = {
        "passed": bool(description) and len(description) <= DESCRIPTION_LIMIT,
        "codePoints": len(description),
        "limit": DESCRIPTION_LIMIT,
    }
    if not description:
        _append_failed(failed, "description_missing")
    if len(description) > DESCRIPTION_LIMIT:
        _append_failed(failed, "description_too_long")

    display_data = _display_data(listing)
    supplied_display = listing.get("productInfoCardData")
    display_passed = supplied_display is None or supplied_display == display_data
    checks["displayConsistency"] = {"passed": display_passed}
    if not display_passed:
        _append_failed(failed, "display_data_mismatch")

    status = "passed" if not failed else "failed"
    validation = {
        "schemaVersion": VALIDATION_SCHEMA,
        "status": status,
        "checkedAt": checked_at or utc_now(),
        "revisionCount": revision_count,
        "checks": checks,
        "failedChecks": failed,
        "titleKeywords": title_keywords,
        "bulletCoverage": bullet_coverage,
        "displayData": display_data,
    }
    if failed:
        is_final = revision_count >= MAX_REVISION_COUNT
        validation["error"] = {
            "code": "seo_constraints_failed" if is_final else "seo_constraints_invalid",
            "message": "Listing SEO 硬约束未通过",
            "nextAction": (
                "修订失败项后重新生成；若关键词与事实或政策冲突，先重算 eligibility 和 plan"
                if not is_final
                else "人工复核失败项、关键词合格性和商品事实后重新开始 Stage B"
            ),
            "retryable": not is_final,
        }
    return validation


def _write_json_atomic(path, value, error_code="artifact_write_failed"):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = None
    temporary_path = None
    try:
        descriptor, temporary_name = tempfile.mkstemp(
            prefix=".{}.".format(path.name),
            suffix=".tmp",
            dir=str(path.parent),
        )
        temporary_path = Path(temporary_name)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            descriptor = None
            json.dump(value, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(str(temporary_path), str(path))
        temporary_path = None
    except OSError:
        raise ContractError(
            error_code,
            "无法原子写入目标文件",
            "检查目标目录权限和磁盘状态后重试",
            {"target": path.name},
        )
    finally:
        if descriptor is not None:
            os.close(descriptor)
        if temporary_path is not None:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass


def _seo_evidence(plan, validation):
    return {
        "schemaVersion": SEO_SCHEMA,
        "source": dict(plan["source"]),
        "topKeywords": list(plan["topKeywords"]),
        "titleKeywords": list(validation["titleKeywords"]),
        "bulletCoverage": list(validation["bulletCoverage"]),
        "searchTermKeywords": list(plan["searchTermKeywords"]),
        "omittedSearchTermKeywords": list(plan.get("omittedSearchTermKeywords", [])),
        "excludedKeywords": list(plan.get("excludedKeywords", [])),
        "warnings": list(plan.get("warnings", [])),
        "validation": validation,
    }


def validate_and_commit(
    plan,
    listing,
    validation_path,
    commit_path=None,
    revision_count=0,
    checked_at=None,
):
    validation = validate_listing(
        plan,
        listing,
        revision_count=revision_count,
        checked_at=checked_at,
    )
    _write_json_atomic(validation_path, validation)
    if validation["status"] != "passed" or commit_path is None:
        return validation
    committed = dict(listing)
    committed.pop("productInfoCardData", None)
    committed.pop("titleKeywordDecisions", None)
    committed["searchTerms"] = plan["searchTerms"]
    committed["seo"] = _seo_evidence(plan, validation)
    try:
        _write_json_atomic(commit_path, committed, error_code="listing_commit_failed")
    except ContractError as error:
        failed_validation = dict(validation)
        failed_validation["status"] = "failed"
        failed_validation["failedChecks"] = list(validation["failedChecks"]) + [
            "listing_commit_failed"
        ]
        failed_validation["error"] = error.as_dict()
        _write_json_atomic(validation_path, failed_validation)
        raise
    return validation


def _load_json(path, label):
    try:
        with Path(path).open("r", encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        raise ContractError(
            "keyword_source_unavailable",
            "{}不存在".format(label),
            "检查任务相对路径后重试",
            {"input": Path(path).name},
        )
    except (OSError, json.JSONDecodeError) as error:
        details = {"input": Path(path).name}
        if isinstance(error, json.JSONDecodeError):
            details.update({"line": error.lineno, "column": error.colno})
        raise ContractError(
            "keyword_dataset_invalid",
            "{}无法读取或解析".format(label),
            "检查文件权限、UTF-8 编码和 JSON 格式",
            details,
        )


def _load_text(path, label):
    try:
        return Path(path).read_text(encoding="utf-8")
    except FileNotFoundError:
        raise ContractError(
            "keyword_source_unavailable",
            "{}不存在".format(label),
            "检查任务相对路径后重试",
            {"input": Path(path).name},
        )
    except (OSError, UnicodeDecodeError):
        raise ContractError(
            "keyword_dataset_invalid",
            "{}无法按 UTF-8 读取".format(label),
            "检查文件权限和 UTF-8 编码",
            {"input": Path(path).name},
        )


def _display_path(path):
    value = Path(path)
    return value.name if value.is_absolute() else str(value)


def _normalize_command(args):
    if args.format == "sellersprite-json":
        dataset = normalize_sellersprite_payload(
            _load_json(args.input, "关键词来源"),
            fetched_at=args.fetched_at,
        )
    elif args.format == "csv":
        dataset = parse_csv_import(
            _load_text(args.input, "关键词来源"),
            provider=args.provider,
            marketplace=args.marketplace,
            data_month=args.data_month,
            keyword_column=args.keyword_column,
            volume_column=args.volume_column,
            fetched_at=args.fetched_at,
        )
    else:
        payload = _load_json(args.input, "关键词来源")
        rows = payload if isinstance(payload, list) else payload.get("items", [])
        source = payload.get("source", {}) if isinstance(payload, dict) else {}
        provider = args.provider or source.get("provider")
        marketplace = args.marketplace or source.get("marketplace")
        data_month = args.data_month or source.get("dataMonth")
        dataset = normalize_import_rows(
            rows,
            provider=provider,
            marketplace=marketplace,
            data_month=data_month,
            keyword_column=args.keyword_column,
            volume_column=args.volume_column,
            fetched_at=args.fetched_at or source.get("fetchedAt"),
            query=source.get("query"),
        )
    _write_json_atomic(args.output, dataset)
    return {
        "status": "success",
        "schemaVersion": dataset["schemaVersion"],
        "itemCount": len(dataset["items"]),
        "output": _display_path(args.output),
    }


def _plan_command(args):
    plan = plan_keywords(
        _load_json(args.dataset, "关键词数据集"),
        _load_json(args.eligibility, "关键词合格性文件"),
    )
    _write_json_atomic(args.output, plan)
    return {
        "status": "success",
        "schemaVersion": plan["schemaVersion"],
        "eligibleKeywordCount": plan["eligibleKeywordCount"],
        "topKeywordCount": len(plan["topKeywords"]),
        "searchTermsUtf8Bytes": len(plan["searchTerms"].encode("utf-8")),
        "output": _display_path(args.output),
    }


def _validate_command(args):
    listing = _load_json(args.listing, "Listing 草稿")
    if args.plan:
        validation = validate_and_commit(
            _load_json(args.plan, "关键词计划"),
            listing,
            validation_path=args.output,
            commit_path=args.commit,
            revision_count=args.revision_count,
            checked_at=args.checked_at,
        )
    else:
        if args.commit:
            raise ContractError(
                "invalid_cli_argument",
                "普通模式校验不接受 --commit",
                "移除 --commit；通过后从 validation.displayData 生成卡片",
            )
        validation = validate_basic_listing(
            listing,
            revision_count=args.revision_count,
            checked_at=args.checked_at,
        )
        _write_json_atomic(args.output, validation)
    result = {
        "status": validation["status"],
        "failedChecks": validation["failedChecks"],
        "output": _display_path(args.output),
    }
    if args.plan and args.commit and validation["status"] == "passed":
        result["commit"] = _display_path(args.commit)
    if "error" in validation:
        result["error"] = validation["error"]
    return result


def build_parser():
    parser = SafeArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(
        dest="command",
        required=True,
        parser_class=SafeArgumentParser,
    )

    normalize_parser = subparsers.add_parser("normalize")
    normalize_parser.add_argument("--input", required=True)
    normalize_parser.add_argument(
        "--format",
        required=True,
        choices=("sellersprite-json", "json", "csv"),
    )
    normalize_parser.add_argument("--output", required=True)
    normalize_parser.add_argument("--provider")
    normalize_parser.add_argument("--marketplace")
    normalize_parser.add_argument("--data-month")
    normalize_parser.add_argument("--keyword-column", default="keyword")
    normalize_parser.add_argument("--volume-column", default="monthlySearchVolume")
    normalize_parser.add_argument("--fetched-at")
    normalize_parser.set_defaults(handler=_normalize_command)

    plan_parser = subparsers.add_parser("plan")
    plan_parser.add_argument("--dataset", required=True)
    plan_parser.add_argument("--eligibility", required=True)
    plan_parser.add_argument("--output", required=True)
    plan_parser.set_defaults(handler=_plan_command)

    validate_parser = subparsers.add_parser("validate")
    validate_parser.add_argument("--plan")
    validate_parser.add_argument("--listing", required=True)
    validate_parser.add_argument("--output", required=True)
    validate_parser.add_argument("--commit")
    validate_parser.add_argument("--revision-count", type=int, default=0)
    validate_parser.add_argument("--checked-at")
    validate_parser.set_defaults(handler=_validate_command)
    return parser


def main(argv=None):
    try:
        args = build_parser().parse_args(argv)
        result = args.handler(args)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result.get("status") == "success" or result.get("status") == "passed" else 1
    except ContractError as error:
        print(
            json.dumps(
                {"status": "failed", "error": error.as_dict()},
                ensure_ascii=False,
            )
        )
        return 1
    except Exception:
        error = ContractError(
            "unexpected_failure",
            "Listing SEO 契约执行发生未分类错误",
            "保留任务产物并检查本地日志或测试",
        )
        print(json.dumps({"status": "failed", "error": error.as_dict()}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

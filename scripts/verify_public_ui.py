"""Repeatable public-browser acceptance for the Forma candidate."""

from __future__ import annotations

import argparse
import json
import re
import time
import zipfile
from pathlib import Path
from typing import Any

from playwright.sync_api import Page, TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
CHROME_CANDIDATES = (
    Path("C:/Program Files/Google/Chrome/Application/chrome.exe"),
    Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"),
    Path("C:/Program Files/Microsoft/Edge/Application/msedge.exe"),
)
COUNTER_PROMPT = """制作一个简洁的单页计数器。
页面必须显著显示“界面回归 OK”。
按钮文字必须严格是“增加计数”。
按钮下方必须显示“已点击 N 次”。
使用 window.projectData 保存 count，刷新页面后仍显示相同计数。
禁止使用 localStorage、sessionStorage、Cookie、网络请求或外部资源。"""
SNAKE_PROMPT = """制作一个可直接玩的贪吃蛇网页游戏。
必须有画布、分数和文字严格为“开始游戏”的按钮。
支持键盘方向键控制；游戏开始后按钮应体现暂停或重置状态。
界面精致、兼容手机；禁止外链、网络请求和 localStorage。
只使用 window.projectData 保存最高分。"""


def project_items(page: Page) -> list[dict[str, Any]]:
    value = page.evaluate(
        """async () => {
          const response = await fetch('/api/projects');
          if (!response.ok) throw new Error('/api/projects HTTP ' + response.status);
          return response.json();
        }"""
    )
    return value if isinstance(value, list) else value.get("projects", [])


def project_detail(page: Page, project_id: str) -> dict[str, Any]:
    return page.evaluate(
        """async (projectId) => {
          const response = await fetch('/api/projects/' + projectId);
          const body = await response.json();
          if (!response.ok) throw new Error(JSON.stringify(body));
          return body;
        }""",
        project_id,
    )


def wait_for_new_version(
    page: Page,
    project_id: str,
    previous: str | None,
    timeout_seconds: int,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_seconds
    last_status: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        detail = project_detail(page, project_id)
        last_status = detail
        run = detail.get("run") or {}
        if run.get("status") in {"failed", "interrupted", "conflicted"}:
            raise AssertionError(
                "generation terminated: " + json.dumps(run, ensure_ascii=False)
            )
        current = detail.get("current_version")
        if current and current != previous and not detail.get("active_run"):
            return detail
        page.wait_for_timeout(1500)
    raise AssertionError(
        "generation timed out; last project state: "
        + json.dumps(last_status, ensure_ascii=False)[:2000]
    )


def wait_for_project(page: Page, timeout_seconds: int) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_seconds
    last: list[dict[str, Any]] = []
    while time.monotonic() < deadline:
        last = project_items(page)
        for item in last:
            if item.get("active_run"):
                continue
            detail = project_detail(page, item["id"])
            run = detail.get("run") or {}
            if run.get("status") in {"failed", "interrupted", "conflicted"}:
                raise AssertionError(
                    "generation terminated: "
                    + json.dumps(run, ensure_ascii=False)[:4000]
                )
            if detail.get("current_version"):
                return detail
        page.wait_for_timeout(1200)
    raise AssertionError(
        "new project did not commit; last /api/projects response: "
        + json.dumps(last, ensure_ascii=False)[:2000]
    )


def wait_for_terminal_run(
    page: Page,
    timeout_seconds: int,
) -> tuple[dict[str, Any], dict[str, Any]]:
    deadline = time.monotonic() + timeout_seconds
    last: list[dict[str, Any]] = []
    while time.monotonic() < deadline:
        last = project_items(page)
        for item in last:
            detail = project_detail(page, item["id"])
            run = detail.get("run") or {}
            if run.get("status") in {"failed", "interrupted", "conflicted"}:
                return detail, run
        page.wait_for_timeout(1000)
    raise AssertionError(
        "run did not reach a terminal failure; last /api/projects response: "
        + json.dumps(last, ensure_ascii=False)[:2000]
    )


def open_project(page: Page, app_url: str, project_id: str) -> None:
    page.goto(f"{app_url}/?project={project_id}", wait_until="networkidle")
    page.locator('iframe[title="生成应用隔离预览"]').wait_for(
        state="visible", timeout=30000
    )


def preview_text(page: Page) -> str:
    frame = page.frame_locator('iframe[title="生成应用隔离预览"]')
    frame.locator("body").wait_for(state="visible", timeout=30000)
    page.wait_for_timeout(700)
    return frame.locator("body").inner_text()


def assert_clean_console(errors: list[str], label: str) -> None:
    if errors:
        raise AssertionError(f"{label}: browser errors: {json.dumps(errors, ensure_ascii=False)}")


def source_evidence(
    page: Page,
    version_id: str,
    artifact: dict[str, Any],
) -> dict[str, Any]:
    files = artifact.get("sandboxFiles") or []
    assert files, "artifact did not expose sandbox files"
    relative = next(
        (item for item in files if re.search(r"\.(?:html?|css|js|mjs|json|md|txt|svg)$", item)),
        files[0],
    )
    file = page.evaluate(
        """async ({ versionId, relative }) => {
          const response = await fetch(
            '/api/versions/' + versionId + '/files?path=' +
              encodeURIComponent(relative)
          );
          const body = await response.json();
          if (!response.ok) throw new Error(JSON.stringify(body));
          return body;
        }""",
        {"versionId": version_id, "relative": relative},
    )
    source = page.evaluate(
        """async (versionId) => {
          const response = await fetch('/api/versions/' + versionId + '/source');
          const body = await response.arrayBuffer();
          return {
            status: response.status,
            type: response.headers.get('content-type'),
            bytes: body.byteLength,
          };
        }""",
        version_id,
    )
    assert source["status"] == 200 and source["bytes"] > 0, source
    return {"file": file, "sourceArchive": source}


def run_counter_case(
    browser: Any,
    app_url: str,
    index: int,
    timeout_seconds: int,
    output_dir: Path,
) -> tuple[Any, Page, dict[str, Any]]:
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    page = context.new_page()
    errors: list[str] = []
    page.on(
        "console",
        lambda message: errors.append(f"console:{message.type}:{message.text}")
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: errors.append(f"pageerror:{error}"))

    page.goto(app_url, wait_until="networkidle", timeout=60000)
    assert project_items(page) == [], "fresh visitor unexpectedly received projects"
    page.get_by_label("需求描述").fill(
        COUNTER_PROMPT + f"\n这是独立回归场景 {index}。"
    )
    page.get_by_label("发送需求").click()
    project = wait_for_project(page, timeout_seconds)
    project_id = project["id"]
    detail = wait_for_new_version(page, project_id, None, timeout_seconds)
    version_id = detail["current_version"]

    open_project(page, app_url, project_id)
    body = preview_text(page)
    assert "界面回归 OK" in body, body[:1200]
    frame = page.frame_locator('iframe[title="生成应用隔离预览"]')
    frame.get_by_role("button", name="增加计数", exact=True).click()
    frame.get_by_text("已点击 1 次", exact=True).wait_for(timeout=10000)

    page.reload(wait_until="networkidle")
    page.locator('iframe[title="生成应用隔离预览"]').wait_for(
        state="visible", timeout=30000
    )
    reloaded = preview_text(page)
    assert "已点击 1 次" in reloaded, reloaded[:1200]
    frame = page.frame_locator('iframe[title="生成应用隔离预览"]')
    frame.get_by_role("button", name="增加计数", exact=True).click()
    frame.get_by_text("已点击 2 次", exact=True).wait_for(timeout=10000)

    files = source_evidence(page, version_id, detail["artifact"])
    page.screenshot(
        path=str(output_dir / f"counter-{index}.png"),
        full_page=True,
    )
    assert_clean_console(errors, f"counter-{index}")
    return context, page, {
        "scenario": f"counter-{index}",
        "projectId": project_id,
        "versionId": version_id,
        "interactionChanged": True,
        "persistedAfterReload": True,
        "secondInteraction": "已点击 2 次",
        "files": files,
        "consoleErrors": errors,
    }


def run_counter_edit(
    page: Page,
    app_url: str,
    case: dict[str, Any],
    timeout_seconds: int,
    output_dir: Path,
) -> dict[str, Any]:
    project_id = case["projectId"]
    previous = case["versionId"]
    open_project(page, app_url, project_id)
    page.get_by_label("需求描述").fill(
        "保留现有计数、刷新持久化和按钮功能；在标题下方新增文字“回归修改成功”；"
        "不要改变按钮文字“增加计数”。"
    )
    page.get_by_label("发送需求").click()
    detail = wait_for_new_version(page, project_id, previous, timeout_seconds)
    assert detail["current_version"] != previous
    open_project(page, app_url, project_id)
    body = preview_text(page)
    assert "回归修改成功" in body, body[:1200]
    frame = page.frame_locator('iframe[title="生成应用隔离预览"]')
    frame.get_by_role("button", name="增加计数", exact=True).click()
    assert re.search(r"已点击 [1-9]\d* 次", frame.locator("body").inner_text())
    page.screenshot(
        path=str(output_dir / "counter-edited.png"),
        full_page=True,
    )
    return {
        "scenario": "counter-edit",
        "projectId": project_id,
        "parentVersion": previous,
        "versionId": detail["current_version"],
        "textAdded": True,
        "originalInteractionPreserved": True,
    }


def run_snake_case(
    browser: Any,
    app_url: str,
    timeout_seconds: int,
    output_dir: Path,
) -> dict[str, Any]:
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    page = context.new_page()
    errors: list[str] = []
    page.on(
        "console",
        lambda message: errors.append(f"console:{message.type}:{message.text}")
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: errors.append(f"pageerror:{error}"))
    page.goto(app_url, wait_until="networkidle", timeout=60000)
    page.get_by_label("需求描述").fill(SNAKE_PROMPT)
    page.get_by_label("发送需求").click()
    project = wait_for_project(page, timeout_seconds)
    project_id = project["id"]
    detail = wait_for_new_version(page, project_id, None, timeout_seconds)
    open_project(page, app_url, project_id)
    frame = page.frame_locator('iframe[title="生成应用隔离预览"]')
    frame.locator("body").wait_for(state="visible", timeout=30000)
    start = frame.get_by_role("button", name="开始游戏", exact=True)
    start.wait_for(state="visible", timeout=15000)
    assert "分数" in frame.locator("body").inner_text()
    start.click()
    page.wait_for_timeout(800)
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(500)
    buttons_after = frame.locator("button").all_inner_texts()
    assert any(re.search(r"暂停|重新开始|重玩", text) for text in buttons_after), buttons_after
    page.screenshot(path=str(output_dir / "snake-started.png"), full_page=True)
    assert_clean_console(errors, "snake")
    context.close()
    return {
        "scenario": "snake",
        "projectId": project_id,
        "versionId": detail["current_version"],
        "started": True,
        "buttonsAfterStart": buttons_after,
        "consoleErrors": errors,
    }


def run_existing_counter_case(
    browser: Any,
    app_url: str,
    project_id: str,
    cookie: str,
    output_dir: Path,
) -> dict[str, Any]:
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    context.add_cookies(
        [{"name": "atoms_session", "value": cookie, "url": app_url}]
    )
    page = context.new_page()
    errors: list[str] = []
    page.on(
        "console",
        lambda message: errors.append(f"console:{message.type}:{message.text}")
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: errors.append(f"pageerror:{error}"))
    open_project(page, app_url, project_id)
    detail = project_detail(page, project_id)
    assert detail.get("current_version"), "existing project has no current version"
    version_id = detail["current_version"]
    body = preview_text(page)
    assert "上线测试成功" in body or "界面回归 OK" in body, body[:1200]
    frame = page.frame_locator('iframe[title="生成应用隔离预览"]')
    buttons = frame.get_by_role("button")
    assert buttons.count() > 0, "generated preview has no button"
    before = frame.locator("body").inner_text()
    buttons.first.click()
    page.wait_for_timeout(700)
    after = frame.locator("body").inner_text()
    assert before != after, "button click did not change preview"
    page.reload(wait_until="networkidle")
    page.locator('iframe[title="生成应用隔离预览"]').wait_for(
        state="visible", timeout=30000
    )
    reloaded = preview_text(page)
    files = source_evidence(page, version_id, detail["artifact"])
    page.locator("#tab-code").click()
    page.get_by_text("app.js", exact=True).first.wait_for(
        state="visible", timeout=15000
    )
    page.locator("#tab-checks").click()
    page.get_by_text(re.compile(r"结构检查|运行检查|交互检查")).first.wait_for(
        state="visible", timeout=15000
    )
    page.locator("#tab-preview").click()
    page.locator('iframe[title="生成应用隔离预览"]').wait_for(
        state="visible", timeout=15000
    )
    mobile_toggle = page.get_by_role("button", name="▯ 移动", exact=True)
    if mobile_toggle.count():
        mobile_toggle.click()
        page.wait_for_timeout(500)
    overflow = page.evaluate(
        "document.documentElement.scrollWidth - document.documentElement.clientWidth"
    )
    assert overflow <= 1, f"workbench horizontal overflow: {overflow}px"
    page.screenshot(
        path=str(output_dir / "existing-counter.png"),
        full_page=True,
    )
    assert_clean_console(errors, "existing-counter")
    mobile_context = browser.new_context(
        viewport={"width": 390, "height": 844},
        is_mobile=True,
    )
    mobile_context.add_cookies(
        [{"name": "atoms_session", "value": cookie, "url": app_url}]
    )
    mobile_page = mobile_context.new_page()
    mobile_errors: list[str] = []
    mobile_page.on(
        "console",
        lambda message: mobile_errors.append(
            f"console:{message.type}:{message.text}"
        )
        if message.type == "error"
        else None,
    )
    mobile_page.on(
        "pageerror", lambda error: mobile_errors.append(f"pageerror:{error}")
    )
    open_project(mobile_page, app_url, project_id)
    mobile_body = preview_text(mobile_page)
    assert "上线测试成功" in mobile_body or "界面回归 OK" in mobile_body
    mobile_overflow = mobile_page.evaluate(
        "document.documentElement.scrollWidth - document.documentElement.clientWidth"
    )
    assert mobile_overflow <= 1, f"mobile horizontal overflow: {mobile_overflow}px"
    mobile_page.screenshot(
        path=str(output_dir / "existing-counter-mobile.png"),
        full_page=True,
    )
    assert_clean_console(mobile_errors, "existing-counter-mobile")
    mobile_context.close()
    isolated_context = browser.new_context(viewport={"width": 1200, "height": 800})
    isolated_page = isolated_context.new_page()
    isolated_page.goto(app_url, wait_until="networkidle", timeout=60000)
    foreign = isolated_page.evaluate(
        """async (projectId) => {
          const list = await fetch('/api/projects');
          const projects = await list.json();
          const detail = await fetch('/api/projects/' + projectId);
          return {
            projectCount: Array.isArray(projects)
              ? projects.length
              : projects.projects?.length,
            detailStatus: detail.status,
          };
        }""",
        project_id,
    )
    assert foreign["projectCount"] == 0, foreign
    assert foreign["detailStatus"] in {400, 403, 404}, foreign
    isolated_context.close()
    context.close()
    return {
        "scenario": "existing-counter",
        "projectId": project_id,
        "versionId": version_id,
        "interactionChanged": True,
        "afterReload": reloaded[:1000],
        "codeView": True,
        "checksView": True,
        "horizontalOverflowPx": overflow,
        "mobileHorizontalOverflowPx": mobile_overflow,
        "mobileConsoleErrors": mobile_errors,
        "foreignVisitor": foreign,
        "files": files,
        "consoleErrors": errors,
    }


def run_provider_error_case(
    browser: Any,
    app_url: str,
    timeout_seconds: int,
    output_dir: Path,
) -> dict[str, Any]:
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    page = context.new_page()
    errors: list[str] = []
    page.on(
        "console",
        lambda message: errors.append(f"console:{message.type}:{message.text}")
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: errors.append(f"pageerror:{error}"))
    page.goto(app_url, wait_until="networkidle", timeout=60000)
    page.get_by_label("需求描述").fill(
        "制作一个极其简单的单页，标题显示“额度错误回归”。"
    )
    page.get_by_label("发送需求").click()
    detail, run = wait_for_terminal_run(page, timeout_seconds)
    page.get_by_text(re.compile(r"429|额度|频繁")).first.wait_for(
        state="visible", timeout=15000
    )
    page.get_by_text("任务失败", exact=True).first.wait_for(
        state="visible", timeout=10000
    )
    assert page.get_by_text("任务进行中", exact=True).count() == 0
    assert page.get_by_text("当前任务执行中", exact=True).count() == 0
    assert page.get_by_text("✓ 项目已保存", exact=True).count() == 0
    page.screenshot(
        path=str(output_dir / "provider-429.png"),
        full_page=True,
    )
    assert_clean_console(errors, "provider-429")
    context.close()
    return {
        "scenario": "provider-429",
        "projectId": detail["id"],
        "runId": run["id"],
        "runStatus": run["status"],
        "userVisibleDiagnostic": run["error"],
        "consoleErrors": errors,
    }


def run_theme_removed_case(
    browser: Any,
    app_url: str,
    output_dir: Path,
) -> dict[str, Any]:
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    page = context.new_page()
    errors: list[str] = []
    page.on(
        "console",
        lambda message: errors.append(f"console:{message.type}:{message.text}")
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: errors.append(f"pageerror:{error}"))
    page.goto(app_url, wait_until="networkidle", timeout=60000)
    project = page.evaluate(
        """async () => {
          const response = await fetch('/api/projects', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ kind: 'slides', title: '主题控件回归' }),
          });
          const body = await response.json();
          if (!response.ok) throw new Error(JSON.stringify(body));
          return body;
        }"""
    )
    page.goto(
        f"{app_url}/?project={project['id']}",
        wait_until="networkidle",
        timeout=60000,
    )
    assert page.get_by_label("演示主题").count() == 0
    assert page.get_by_text("演示主题", exact=True).count() == 0
    assert page.get_by_text("保持当前 / 自动选择", exact=True).count() == 0
    page.screenshot(
        path=str(output_dir / "theme-selector-removed.png"),
        full_page=True,
    )
    assert_clean_console(errors, "theme-selector-removed")
    context.close()
    return {
        "scenario": "theme-selector-removed",
        "projectId": project["id"],
        "selectorCount": 0,
        "consoleErrors": errors,
    }


def run_ppt_download_case(
    browser: Any,
    app_url: str,
    project_id: str,
    cookie: str,
    output_dir: Path,
) -> dict[str, Any]:
    context = browser.new_context(
        viewport={"width": 1440, "height": 1000},
        accept_downloads=True,
    )
    context.add_cookies(
        [{"name": "atoms_session", "value": cookie, "url": app_url}]
    )
    page = context.new_page()
    errors: list[str] = []
    page.on(
        "console",
        lambda message: errors.append(f"console:{message.type}:{message.text}")
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: errors.append(f"pageerror:{error}"))
    page.goto(
        f"{app_url}/?project={project_id}",
        wait_until="networkidle",
        timeout=60000,
    )
    page.locator(".slide-editor").wait_for(state="visible", timeout=30000)
    export_button = page.get_by_role("button", name=re.compile(r"导出 PPTX"))
    export_button.wait_for(state="visible", timeout=15000)
    with page.expect_download(timeout=30000) as download_info:
        export_button.click()
    download = download_info.value
    path = output_dir / "downloaded-export.pptx"
    download.save_as(path)
    assert path.exists() and path.stat().st_size > 1000
    assert page.locator(".export-bar").count() == 0
    with zipfile.ZipFile(path) as package:
        slide_names = sorted(
            name
            for name in package.namelist()
            if re.fullmatch(r"ppt/slides/slide\d+\.xml", name)
        )
    assert slide_names, "downloaded file is not a PPTX package"
    page.get_by_text(re.compile(r"PPTX 已生成并开始下载")).wait_for(
        state="visible", timeout=10000
    )
    page.screenshot(
        path=str(output_dir / "ppt-downloaded.png"),
        full_page=True,
    )
    assert_clean_console(errors, "ppt-download")
    context.close()
    return {
        "scenario": "ppt-download",
        "projectId": project_id,
        "filename": download.suggested_filename,
        "bytes": path.stat().st_size,
        "slides": len(slide_names),
        "consoleErrors": errors,
    }


def run_acceptance_report_case(
    browser: Any,
    app_url: str,
    project_id: str,
    cookie: str,
    output_dir: Path,
) -> dict[str, Any]:
    context = browser.new_context(
        viewport={"width": 1440, "height": 1000},
        accept_downloads=True,
    )
    context.add_cookies(
        [{"name": "atoms_session", "value": cookie, "url": app_url}]
    )
    page = context.new_page()
    errors: list[str] = []
    page.on(
        "console",
        lambda message: errors.append(f"console:{message.type}:{message.text}")
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: errors.append(f"pageerror:{error}"))
    open_project(page, app_url, project_id)
    page.locator("#tab-checks").click()
    download_button = page.get_by_role(
        "button", name=re.compile(r"导出交付验收报告")
    )
    download_button.wait_for(state="visible", timeout=15000)
    with page.expect_download(timeout=30000) as download_info:
        download_button.click()
    download = download_info.value
    path = output_dir / "acceptance-report.md"
    download.save_as(path)
    text = path.read_text(encoding="utf-8")
    assert "# Forma 交付验收报告" in text
    assert project_id in text
    assert "## 验收结论" in text
    assert "## 检查明细" in text
    assert "## 产物与证据" in text
    page.get_by_text(re.compile(r"验收报告已下载")).wait_for(
        state="visible", timeout=10000
    )
    page.screenshot(
        path=str(output_dir / "acceptance-report.png"),
        full_page=True,
    )
    assert_clean_console(errors, "acceptance-report")
    context.close()
    return {
        "scenario": "acceptance-report",
        "projectId": project_id,
        "filename": download.suggested_filename,
        "bytes": path.stat().st_size,
        "containsVersion": True,
        "containsChecks": True,
        "consoleErrors": errors,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--url",
        default="https://revolution-firefox-medicaid-relocation.trycloudflare.com",
    )
    parser.add_argument("--runs", type=int, default=2)
    parser.add_argument("--timeout", type=int, default=420)
    parser.add_argument("--snake", action="store_true")
    parser.add_argument("--no-edit", action="store_true")
    parser.add_argument("--expect-provider-error", action="store_true")
    parser.add_argument("--verify-theme-removed", action="store_true")
    parser.add_argument("--verify-ppt-download", action="store_true")
    parser.add_argument("--verify-acceptance-report", action="store_true")
    parser.add_argument("--project-id")
    parser.add_argument("--cookie")
    parser.add_argument("--output", default=".data/python-ui-acceptance")
    args = parser.parse_args()
    executable = next((path for path in CHROME_CANDIDATES if path.exists()), None)
    if executable is None:
        raise SystemExit("Chrome or Edge executable is required")
    output_dir = (ROOT / args.output).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    results: list[dict[str, Any]] = []

    report: dict[str, Any] = {"ok": False, "url": args.url, "results": results}
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                executable_path=str(executable), headless=True
            )
            first_context = None
            first_page = None
            first_case = None
            try:
                if args.verify_acceptance_report:
                    if not args.project_id or not args.cookie:
                        raise AssertionError(
                            "--verify-acceptance-report requires --project-id and --cookie"
                        )
                    results.append(
                        run_acceptance_report_case(
                            browser,
                            args.url,
                            args.project_id,
                            args.cookie,
                            output_dir,
                        )
                    )
                elif args.verify_ppt_download:
                    if not args.project_id or not args.cookie:
                        raise AssertionError(
                            "--verify-ppt-download requires --project-id and --cookie"
                        )
                    results.append(
                        run_ppt_download_case(
                            browser,
                            args.url,
                            args.project_id,
                            args.cookie,
                            output_dir,
                        )
                    )
                elif args.verify_theme_removed:
                    results.append(
                        run_theme_removed_case(
                            browser,
                            args.url,
                            output_dir,
                        )
                    )
                elif args.expect_provider_error:
                    results.append(
                        run_provider_error_case(
                            browser,
                            args.url,
                            args.timeout,
                            output_dir,
                        )
                    )
                elif args.project_id and args.cookie:
                    results.append(
                        run_existing_counter_case(
                            browser,
                            args.url,
                            args.project_id,
                            args.cookie,
                            output_dir,
                        )
                    )
                else:
                    for index in range(1, args.runs + 1):
                        context, page, evidence = run_counter_case(
                            browser,
                            args.url,
                            index,
                            args.timeout,
                            output_dir,
                        )
                        results.append(evidence)
                        if first_case is None:
                            first_context, first_page, first_case = (
                                context,
                                page,
                                evidence,
                            )
                        else:
                            context.close()
                    if (
                        not args.no_edit
                        and first_page is not None
                        and first_case is not None
                    ):
                        try:
                            results.append(
                                run_counter_edit(
                                    first_page,
                                    args.url,
                                    first_case,
                                    args.timeout,
                                    output_dir,
                                )
                            )
                        except PlaywrightTimeoutError as error:
                            raise AssertionError(
                                f"counter edit timed out: {error}"
                            ) from error
                    if args.snake:
                        results.append(
                            run_snake_case(
                                browser,
                                args.url,
                                args.timeout,
                                output_dir,
                            )
                        )
                report["ok"] = True
            finally:
                if first_context is not None:
                    first_context.close()
                browser.close()
    except Exception as error:
        report["error"] = f"{type(error).__name__}: {error}"
    finally:
        report_path = output_dir / "report.json"
        report_path.write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    if not report["ok"]:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        raise SystemExit(1)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"Evidence: {report_path}")


if __name__ == "__main__":
    main()

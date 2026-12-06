#!/usr/bin/env python3
"""Deterministic helpers for native PPTX inspection and field edits."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

from pptx import Presentation
from pptx.enum.text import MSO_AUTO_SIZE
from pptx.util import Inches, Pt
from PIL import Image

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


def text_shapes(slide):
    title = title_placeholder(slide)
    values = []
    for shape in slide.shapes:
        if shape == title or not getattr(shape, "has_text_frame", False):
            continue
        text = shape.text.strip()
        if text:
            values.append(shape)
    return title, values


def shape_lines(shape):
    return [
        paragraph.text.strip()
        for paragraph in shape.text_frame.paragraphs
        if paragraph.text.strip()
    ]


def inspect_deck(path: str):
    prs = Presentation(path)
    slides = []
    for index, slide in enumerate(prs.slides, start=1):
        title_shape, bodies = text_shapes(slide)
        title = title_shape.text.strip() if title_shape is not None else ""
        body = shape_lines(bodies[0]) if bodies else []
        secondary = shape_lines(bodies[1]) if len(bodies) > 1 else []
        layout = "cover" if index == 1 else "two-column" if secondary else "bullets"
        table_rows = []
        for shape in slide.shapes:
            if getattr(shape, "has_table", False):
                table_rows = [
                    [cell.text.strip() for cell in row.cells]
                    for row in shape.table.rows
                ]
                layout = "table"
                break
        if not title:
            title = f"第 {index} 页"
        notes = ""
        try:
            notes = slide.notes_slide.notes_text_frame.text.strip()
        except Exception:
            pass
        slides.append(
            {
                "id": f"native-{index}",
                "layout": layout,
                "title": title,
                "body": body if layout != "table" else [],
                "secondary": secondary if layout == "two-column" else [],
                **(
                    {
                        "table": {
                            "columns": table_rows[0],
                            "rows": table_rows[1:],
                        }
                    }
                    if layout == "table" and len(table_rows) > 1
                    else {}
                ),
                **({"notes": notes} if notes else {}),
            }
        )
    return {
        "kind": "slides",
        "schemaVersion": 1,
        "title": prs.core_properties.title or Path(path).stem,
        "theme": {
            "name": "原生 PPTX",
            "background": "#FFFFFF",
            "foreground": "#111111",
            "accent": "#4472C4",
        },
        "slides": slides,
    }


def iter_shapes(shapes):
    for shape in shapes:
        yield shape
        if getattr(shape, "shape_type", None) == 6:  # MSO_SHAPE_TYPE.GROUP
            yield from iter_shapes(shape.shapes)


def estimate_text_overflow(shape):
    if not getattr(shape, "has_text_frame", False):
        return 0.0
    text = shape.text.strip()
    if not text or shape.width is None or shape.height is None:
        return 0.0
    width_pt = max(1.0, shape.width / 12700.0)
    height_pt = max(1.0, shape.height / 12700.0)
    needed_pt = 0.0
    for paragraph in shape.text_frame.paragraphs:
        paragraph_text = paragraph.text.strip()
        if not paragraph_text:
            continue
        sizes = [
            run.font.size.pt
            for run in paragraph.runs
            if run.font.size is not None
        ]
        if paragraph.font.size is not None:
            sizes.append(paragraph.font.size.pt)
        font_pt = max(sizes) if sizes else 18.0
        # CJK glyphs are close to square; this deliberately errs toward
        # flagging crowded placeholder text rather than hiding overflow.
        chars_per_line = max(1.0, width_pt / max(font_pt * 0.92, 1.0))
        lines = max(1, math.ceil(len(paragraph_text) / chars_per_line))
        needed_pt += lines * font_pt * 1.28
        if paragraph.space_after is not None:
            needed_pt += paragraph.space_after.pt
        if paragraph.space_before is not None:
            needed_pt += paragraph.space_before.pt
    return needed_pt / max(height_pt, 1.0)


def validate_quality(prs):
    errors = []
    warnings = []
    slide_width = int(prs.slide_width or 0)
    slide_height = int(prs.slide_height or 0)
    tolerance = int(0.05 * 914400)
    for slide_index, slide in enumerate(prs.slides, start=1):
        shapes = list(iter_shapes(slide.shapes))
        if not shapes:
            warnings.append(f"第{slide_index}页没有图形内容")
        has_text = False
        for shape in shapes:
            left = int(shape.left or 0)
            top = int(shape.top or 0)
            width = int(shape.width or 0)
            height = int(shape.height or 0)
            if (
                left < -tolerance
                or top < -tolerance
                or left + width > slide_width + tolerance
                or top + height > slide_height + tolerance
            ):
                errors.append(
                    f"第{slide_index}页图形“{getattr(shape, 'name', '')}”超出画布边界"
                )
            if getattr(shape, "has_text_frame", False) and shape.text.strip():
                has_text = True
                ratio = estimate_text_overflow(shape)
                if ratio > 2.2:
                    errors.append(
                        f"第{slide_index}页文字“{shape.text.strip()[:28]}”预计需要约{ratio:.1f}倍容器高度"
                    )
                elif ratio > 1.35:
                    warnings.append(
                        f"第{slide_index}页文字“{shape.text.strip()[:28]}”可能拥挤，预计需要约{ratio:.1f}倍容器高度"
                    )
        if not has_text:
            warnings.append(f"第{slide_index}页没有可编辑文字")
    if slide_width <= 0 or slide_height <= 0:
        errors.append("幻灯片画布尺寸无效")
    return {"errors": errors, "warnings": warnings}


def set_shape_lines(shape, values):
    frame = shape.text_frame
    frame.clear()
    first = True
    for value in values:
        paragraph = frame.paragraphs[0] if first else frame.add_paragraph()
        first = False
        paragraph.text = str(value)


def apply_edits(source: str, output: str, edits_path: str):
    prs = Presentation(source)
    edits = json.loads(Path(edits_path).read_text(encoding="utf-8"))
    for edit in edits:
        slide = prs.slides[int(edit["slideIndex"])]
        title, bodies = text_shapes(slide)
        field = str(edit["field"])
        value = edit.get("value", "")
        if field == "title" and title is not None:
            title.text = str(value)
        elif field == "body" and bodies:
            set_shape_lines(bodies[0], value if isinstance(value, list) else [value])
        elif field == "secondary" and len(bodies) > 1:
            set_shape_lines(bodies[1], value if isinstance(value, list) else [value])
        elif field == "notes":
            slide.notes_slide.notes_text_frame.text = str(value)
        else:
            raise ValueError(f"unsupported native edit target: {field}")
    prs.save(output)
    return {"slides": len(prs.slides), "output": output}


def clear_slides(prs):
    slide_ids = prs.slides._sldIdLst
    for slide_id in list(slide_ids):
        relation_id = slide_id.rId
        prs.part.drop_rel(relation_id)
        slide_ids.remove(slide_id)


def layout_for(prs, kind: str):
    layouts = list(prs.slide_layouts)
    if kind == "cover":
        return next(
            (layout for layout in layouts if "标题幻灯片" in layout.name),
            layouts[0],
        )
    return next(
        (layout for layout in layouts if "标题和内容" in layout.name),
        layouts[min(1, len(layouts) - 1)],
    )


def placeholder_by_type(slide, placeholder_type):
    for shape in slide.placeholders:
        if shape.placeholder_format.type == placeholder_type:
            return shape
    return None


def title_placeholder(slide):
    for shape in slide.shapes:
        if shape.name == "__forma_title__" and shape.has_text_frame:
            return shape
    title = slide.shapes.title
    if title is not None:
        return title
    for shape in slide.placeholders:
        if (
            shape.placeholder_format.idx == 0
            or "标题" in shape.name
            or "title" in shape.name.lower()
        ):
            return shape
    return next(
        (
            shape
            for shape in slide.shapes
            if getattr(shape, "has_text_frame", False) and shape.text.strip()
        ),
        None,
    )


def content_placeholder(slide, title):
    for name in ("__forma_body__", "__forma_subtitle__"):
        for shape in slide.shapes:
            if shape.name == name and shape.has_text_frame:
                return shape
    preferred = placeholder_by_type(slide, 2) or placeholder_by_type(slide, 4)
    if preferred is not None:
        return preferred
    for shape in slide.placeholders:
        if shape != title and getattr(shape, "has_text_frame", False):
            return shape
    return next(
        (
            shape
            for shape in slide.shapes
            if shape != title
            and getattr(shape, "has_text_frame", False)
            and shape.text.strip()
        ),
        None,
    )


def build_from_plan(
    source: str, plan_path: str, sources_path: str, output: str
):
    prs = Presentation(source)
    plan = json.loads(Path(plan_path).read_text(encoding="utf-8"))
    sources = json.loads(Path(sources_path).read_text(encoding="utf-8"))
    assets = {item["alias"]: item["file"] for item in sources.get("pdfAssets", [])}
    clear_slides(prs)
    if plan.get("title"):
        prs.core_properties.title = str(plan["title"])
    for item in plan["slides"]:
        kind = str(item.get("layout", "content"))
        layout = layout_for(prs, kind)
        slide = prs.slides.add_slide(layout)
        title = title_placeholder(slide)
        if title is not None:
            title.text = str(item.get("title", ""))
        else:
            box = slide.shapes.add_textbox(
                Inches(0.5), Inches(0.35), Inches(12.3), Inches(0.8)
            )
            box.name = "__forma_title__"
            box.text_frame.text = str(item.get("title", ""))
            title = box
        if kind == "cover":
            subtitle = content_placeholder(slide, title)
            if subtitle is not None:
                set_shape_lines(
                    subtitle,
                    item.get("subtitle", item.get("body", [])),
                )
            else:
                box = slide.shapes.add_textbox(
                    Inches(0.8), Inches(2.1), Inches(11.5), Inches(3.2)
                )
                box.name = "__forma_subtitle__"
                set_shape_lines(box, item.get("subtitle", item.get("body", [])))
        else:
            body = content_placeholder(slide, title)
            image_alias = item.get("image")
            if body is not None:
                body.left = Inches(0.65)
                body.top = Inches(1.45)
                body.width = (
                    Inches(5.35) if image_alias else Inches(11.9)
                )
                body.height = Inches(5.2)
                body.text_frame.word_wrap = True
                body.text_frame.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE
                set_shape_lines(body, item.get("body", []))
                for paragraph in body.text_frame.paragraphs:
                    paragraph.space_after = Pt(6)
            else:
                body = slide.shapes.add_textbox(
                    Inches(0.65),
                    Inches(1.45),
                    Inches(5.35) if image_alias else Inches(11.9),
                    Inches(5.2),
                )
                body.name = "__forma_body__"
                body.text_frame.word_wrap = True
                body.text_frame.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE
                set_shape_lines(body, item.get("body", []))
            if image_alias:
                image_file = assets.get(image_alias)
                if not image_file:
                    raise ValueError(
                        f"unknown source image alias: {image_alias}"
                    )
                with Image.open(image_file) as source:
                    image_width, image_height = source.size
                max_width, max_height = 6.25, 5.2
                image_ratio = image_width / image_height
                if image_ratio >= max_width / max_height:
                    picture_width = max_width
                    picture_height = max_width / image_ratio
                else:
                    picture_height = max_height
                    picture_width = max_height * image_ratio
                slide.shapes.add_picture(
                    image_file,
                    Inches(12.35 - picture_width),
                    Inches(1.4),
                    width=Inches(picture_width),
                    height=Inches(picture_height),
                )
        notes = item.get("notes")
        if notes:
            slide.notes_slide.notes_text_frame.text = str(notes)
    prs.save(output)
    return {"slides": len(prs.slides), "output": output}


def main():
    command = sys.argv[1]
    if command == "inspect":
        print(json.dumps(inspect_deck(sys.argv[2]), ensure_ascii=False))
    elif command == "validate":
        prs = Presentation(sys.argv[2])
        if len(prs.slides) < 1:
            raise ValueError("PPTX contains no slides")
        quality = validate_quality(prs)
        print(json.dumps({"slides": len(prs.slides), **quality}, ensure_ascii=False))
    elif command == "apply-edits":
        print(
            json.dumps(
                apply_edits(sys.argv[2], sys.argv[3], sys.argv[4]),
                ensure_ascii=False,
            )
        )
    elif command == "build":
        print(
            json.dumps(
                build_from_plan(
                    sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
                ),
                ensure_ascii=False,
            )
        )
    elif command == "create-template":
        prs = Presentation()
        prs.slide_width = Inches(13.333333)
        prs.slide_height = Inches(7.5)
        prs.core_properties.title = "Forma presentation"
        prs.save(sys.argv[2])
        print(json.dumps({"slides": 0, "output": sys.argv[2]}))
    else:
        raise ValueError(f"unknown command: {command}")


if __name__ == "__main__":
    main()

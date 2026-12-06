#!/usr/bin/env python3
"""Deterministic helpers for native PPTX inspection and field edits."""

from __future__ import annotations

import json
import math
import sys
from io import BytesIO
from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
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


def shape_percent_box(shape, slide_width, slide_height, field):
    if (
        slide_width <= 0
        or slide_height <= 0
        or shape.left is None
        or shape.top is None
        or shape.width is None
        or shape.height is None
    ):
        return None
    left = max(0, min(slide_width, int(shape.left)))
    top = max(0, min(slide_height, int(shape.top)))
    right = max(left, min(slide_width, int(shape.left + shape.width)))
    bottom = max(top, min(slide_height, int(shape.top + shape.height)))
    if right <= left or bottom <= top:
        return None
    target = {
        "kind": "text",
        "field": field,
        "x": round(left * 100.0 / slide_width, 4),
        "y": round(top * 100.0 / slide_height, 4),
        "w": round((right - left) * 100.0 / slide_width, 4),
        "h": round((bottom - top) * 100.0 / slide_height, 4),
    }
    target.update(shape_text_style(shape, slide_width))
    return target


def shape_text_style(shape, slide_width):
    if not getattr(shape, "has_text_frame", False) or slide_width <= 0:
        return {}
    paragraphs = [
        paragraph
        for paragraph in shape.text_frame.paragraphs
        if paragraph.text.strip()
    ]
    first = paragraphs[0] if paragraphs else shape.text_frame.paragraphs[0]
    sizes = []
    font_families = []
    font_colors = []
    bold_values = []
    for paragraph in paragraphs or [first]:
        sizes.extend(
            run.font.size.pt
            for run in paragraph.runs
            if run.font.size is not None
        )
        font_families.extend(
            run.font.name for run in paragraph.runs if run.font.name
        )
        bold_values.extend(
            run.font.bold
            for run in paragraph.runs
            if run.font.bold is not None
        )
        for run in paragraph.runs:
            try:
                color = run.font.color.rgb
                if color is not None:
                    font_colors.append("#" + str(color))
            except Exception:
                pass
        if paragraph.font.size is not None:
            sizes.append(paragraph.font.size.pt)
        if paragraph.font.name:
            font_families.append(paragraph.font.name)
        if paragraph.font.bold is not None:
            bold_values.append(paragraph.font.bold)
        try:
            color = paragraph.font.color.rgb
            if color is not None:
                font_colors.append("#" + str(color))
        except Exception:
            pass
    font_pt = max(sizes) if sizes else 18.0
    slide_width_pt = max(1.0, slide_width / 12700.0)
    alignment = first.alignment
    if alignment == PP_ALIGN.CENTER:
        text_align = "center"
    elif alignment == PP_ALIGN.RIGHT:
        text_align = "right"
    elif alignment in (PP_ALIGN.JUSTIFY, PP_ALIGN.JUSTIFY_LOW):
        text_align = "justify"
    else:
        text_align = "left"
    anchor = shape.text_frame.vertical_anchor
    if anchor in (MSO_ANCHOR.MIDDLE,):
        vertical_anchor = "middle"
    elif anchor in (MSO_ANCHOR.BOTTOM,):
        vertical_anchor = "bottom"
    else:
        vertical_anchor = "top"
    frame = shape.text_frame
    def cqw(value):
        return round(max(0, int(value or 0)) * 100.0 / slide_width, 4)
    return {
        "fontSizeCqw": round(font_pt * 100.0 / slide_width_pt, 4),
        **(
            {"fontFamily": max(font_families, key=len)}
            if font_families
            else {}
        ),
        **({"fontColor": font_colors[0]} if font_colors else {}),
        **({"bold": any(bold_values)} if bold_values else {}),
        "textAlign": text_align,
        "verticalAnchor": vertical_anchor,
        "paddingLeftCqw": cqw(frame.margin_left),
        "paddingRightCqw": cqw(frame.margin_right),
        "paddingTopCqw": cqw(frame.margin_top),
        "paddingBottomCqw": cqw(frame.margin_bottom),
        "rotation": round(float(getattr(shape, "rotation", 0) or 0), 4),
    }


def table_text_targets(shape, slide_width, slide_height):
    if not getattr(shape, "has_table", False):
        return []
    table = shape.table
    left = int(shape.left or 0)
    top = int(shape.top or 0)
    width = int(shape.width or 0)
    height = int(shape.height or 0)
    if width <= 0 or height <= 0:
        return []
    column_widths = [int(column.width or 0) for column in table.columns]
    row_heights = [int(row.height or 0) for row in table.rows]
    if not column_widths or any(value <= 0 for value in column_widths):
        column_widths = [width // max(1, len(table.columns))] * len(
            table.columns
        )
    if not row_heights or any(value <= 0 for value in row_heights):
        row_heights = [height // max(1, len(table.rows))] * len(table.rows)
    targets = []
    y = top
    for row_index, row_height in enumerate(row_heights):
        x = left
        for column_index, column_width in enumerate(column_widths):
            field = (
                f"table.columns.{column_index}"
                if row_index == 0
                else f"table.rows.{row_index - 1}.{column_index}"
            )
            targets.append(
                {
                    "kind": "text",
                    "field": field,
                    "x": round(x * 100.0 / slide_width, 4),
                    "y": round(y * 100.0 / slide_height, 4),
                    "w": round(column_width * 100.0 / slide_width, 4),
                    "h": round(row_height * 100.0 / slide_height, 4),
                }
            )
            x += column_width
        y += row_height
    return targets


def picture_targets(slide, slide_width, slide_height):
    targets = []
    for picture_index, shape in enumerate(
        (
            shape
            for shape in slide.shapes
            if shape.shape_type == MSO_SHAPE_TYPE.PICTURE
        )
    ):
        target = shape_percent_box(
            shape,
            slide_width,
            slide_height,
            f"picture.{picture_index}",
        )
        if target:
            target["kind"] = "image"
            target.pop("fontSizeCqw", None)
            target.pop("fontFamily", None)
            target.pop("fontColor", None)
            target.pop("bold", None)
            target.pop("textAlign", None)
            target.pop("verticalAnchor", None)
            target.pop("paddingLeftCqw", None)
            target.pop("paddingRightCqw", None)
            target.pop("paddingTopCqw", None)
            target.pop("paddingBottomCqw", None)
            target.pop("rotation", None)
            targets.append(target)
    return targets


def inspect_targets(path: str):
    prs = Presentation(path)
    slide_width = int(prs.slide_width or 0)
    slide_height = int(prs.slide_height or 0)
    slides = []
    for slide in prs.slides:
        title, bodies = text_shapes(slide)
        targets = []
        if title is not None:
            target = shape_percent_box(
                title, slide_width, slide_height, "title"
            )
            if target:
                targets.append(target)
        text_fields = ["body", "secondary"]
        for field, shape in zip(text_fields, bodies):
            target = shape_percent_box(
                shape, slide_width, slide_height, field
            )
            if target:
                targets.append(target)
        for shape in slide.shapes:
            targets.extend(
                table_text_targets(shape, slide_width, slide_height)
            )
            if getattr(shape, "has_table", False):
                break
        targets.extend(picture_targets(slide, slide_width, slide_height))
        slides.append({"targets": targets})
    return {
        "aspectRatio": round(slide_width / max(1, slide_height), 6),
        "slides": slides,
    }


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


def create_textless_preview(source: str, output: str):
    """Hide editable text while retaining template shapes and source pictures."""
    prs = Presentation(source)
    cleared = 0
    for slide in prs.slides:
        title, bodies = text_shapes(slide)
        editable = ([title] if title is not None else []) + bodies[:2]
        for shape in editable:
            if getattr(shape, "has_text_frame", False):
                shape.text = ""
                cleared += 1
        for shape in slide.shapes:
            if not getattr(shape, "has_table", False):
                continue
            for row in shape.table.rows:
                for cell in row.cells:
                    cell.text = ""
                    cleared += 1
    prs.save(output)
    return {"slides": len(prs.slides), "cleared": cleared, "output": output}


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
        table_target = None
        if field.startswith("table."):
            table_target = next(
                (
                    shape
                    for shape in slide.shapes
                    if getattr(shape, "has_table", False)
                ),
                None,
            )
        if field == "title" and title is not None:
            title.text = str(value)
        elif field == "body" and bodies:
            set_shape_lines(bodies[0], value if isinstance(value, list) else [value])
        elif field == "secondary" and len(bodies) > 1:
            set_shape_lines(bodies[1], value if isinstance(value, list) else [value])
        elif table_target is not None:
            parts = field.split(".")
            if parts[:2] == ["table", "columns"] and len(parts) == 3:
                row_index, column_index = 0, int(parts[2])
            elif (
                parts[:2] == ["table", "rows"]
                and len(parts) == 4
            ):
                row_index, column_index = int(parts[2]) + 1, int(parts[3])
            else:
                raise ValueError(f"unsupported native table target: {field}")
            table_target.table.cell(row_index, column_index).text = str(value)
        elif field == "notes":
            slide.notes_slide.notes_text_frame.text = str(value)
        else:
            raise ValueError(f"unsupported native edit target: {field}")
    prs.save(output)
    return {"slides": len(prs.slides), "output": output}


def picture_shapes(slide):
    return [
        shape
        for shape in slide.shapes
        if shape.shape_type == MSO_SHAPE_TYPE.PICTURE
    ]


def replace_picture_shape(slide, picture, image_file: Path):
    blip = picture._element.blipFill.blip
    old_relationship_id = blip.rEmbed
    _, new_relationship_id = slide.part.get_or_add_image_part(
        str(image_file)
    )
    blip.rEmbed = new_relationship_id
    if old_relationship_id and old_relationship_id != new_relationship_id:
        slide.part.drop_rel(old_relationship_id)


def replace_pictures(source: str, output: str, edits_path: str):
    prs = Presentation(source)
    edits_file = Path(edits_path).resolve()
    edits = json.loads(edits_file.read_text(encoding="utf-8"))
    replaced = []
    for edit in edits:
        slide_index = int(edit["slideIndex"])
        picture_index = int(edit["pictureIndex"])
        if slide_index < 0 or slide_index >= len(prs.slides):
            raise ValueError(f"slide index out of range: {slide_index}")
        slide = prs.slides[slide_index]
        pictures = picture_shapes(slide)
        if picture_index < 0 or picture_index >= len(pictures):
            raise ValueError(
                f"slide {slide_index + 1} has no picture {picture_index}"
            )
        image_file = (edits_file.parent / str(edit["path"])).resolve()
        if not image_file.is_file():
            raise ValueError(f"replacement image does not exist: {image_file}")
        replace_picture_shape(slide, pictures[picture_index], image_file)
        replaced.append(
            {
                "slideIndex": slide_index,
                "pictureIndex": picture_index,
                "image": str(image_file),
            }
        )
    prs.save(output)
    return {
        "slides": len(prs.slides),
        "output": output,
        "replaced": replaced,
    }


def current_picture_crop(picture):
    left = max(0.0, float(getattr(picture, "crop_left", 0) or 0))
    top = max(0.0, float(getattr(picture, "crop_top", 0) or 0))
    right = max(0.0, float(getattr(picture, "crop_right", 0) or 0))
    bottom = max(0.0, float(getattr(picture, "crop_bottom", 0) or 0))
    if left + right >= 1 or top + bottom >= 1:
        raise ValueError("picture has invalid existing crop values")
    return left, top, right, bottom


def extract_picture(
    source: str,
    slide_index: str,
    picture_index: str,
    output: str,
):
    prs = Presentation(source)
    slide_number = int(slide_index)
    if slide_number < 0 or slide_number >= len(prs.slides):
        raise ValueError(f"slide index out of range: {slide_number}")
    pictures = picture_shapes(prs.slides[slide_number])
    index = int(picture_index)
    if index < 0 or index >= len(pictures):
        raise ValueError(f"slide {slide_number + 1} has no picture {index}")
    picture = pictures[index]
    left, top, right, bottom = current_picture_crop(picture)
    with Image.open(BytesIO(picture.image.blob)) as source_image:
        width, height = source_image.size
        crop_box = (
            round(left * width),
            round(top * height),
            round((1 - right) * width),
            round((1 - bottom) * height),
        )
        visible = source_image.crop(crop_box).convert("RGB")
        visible.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
        visible.save(output, "PNG")
        result_size = visible.size
    return {
        "slideIndex": slide_number,
        "pictureIndex": index,
        "output": output,
        "width": result_size[0],
        "height": result_size[1],
        "crop": [left, top, right, bottom],
    }


def crop_picture(
    source: str,
    slide_index: str,
    picture_index: str,
    x: str,
    y: str,
    width: str,
    height: str,
    output: str,
):
    values = [float(value) for value in (x, y, width, height)]
    if any(value < 0 or value > 1 for value in values):
        raise ValueError("crop coordinates must be between 0 and 1")
    if values[2] < 0.02 or values[3] < 0.02:
        raise ValueError("crop width and height must be at least 0.02")
    if values[0] + values[2] > 1.000001 or values[1] + values[3] > 1.000001:
        raise ValueError("crop box exceeds the visible picture")
    prs = Presentation(source)
    slide_number = int(slide_index)
    if slide_number < 0 or slide_number >= len(prs.slides):
        raise ValueError(f"slide index out of range: {slide_number}")
    pictures = picture_shapes(prs.slides[slide_number])
    index = int(picture_index)
    if index < 0 or index >= len(pictures):
        raise ValueError(f"slide {slide_number + 1} has no picture {index}")
    picture = pictures[index]
    old_left, old_top, old_right, old_bottom = current_picture_crop(picture)
    visible_width = 1 - old_left - old_right
    visible_height = 1 - old_top - old_bottom
    picture.crop_left = old_left + values[0] * visible_width
    picture.crop_top = old_top + values[1] * visible_height
    picture.crop_right = old_right + (1 - values[0] - values[2]) * visible_width
    picture.crop_bottom = (
        old_bottom + (1 - values[1] - values[3]) * visible_height
    )
    prs.save(output)
    return {
        "slideIndex": slide_number,
        "pictureIndex": index,
        "crop": [
            picture.crop_left,
            picture.crop_top,
            picture.crop_right,
            picture.crop_bottom,
        ],
        "output": output,
    }


def resize_picture(
    source: str,
    slide_index: str,
    picture_index: str,
    scale: str,
    output: str,
):
    factor = float(scale)
    if not math.isfinite(factor) or factor < 0.1 or factor > 5:
        raise ValueError("picture scale must be between 0.1 and 5")
    prs = Presentation(source)
    slide_number = int(slide_index)
    if slide_number < 0 or slide_number >= len(prs.slides):
        raise ValueError(f"slide index out of range: {slide_number}")
    slide = prs.slides[slide_number]
    pictures = picture_shapes(slide)
    index = int(picture_index)
    if index < 0 or index >= len(pictures):
        raise ValueError(f"slide {slide_number + 1} has no picture {index}")
    picture = pictures[index]
    if (
        picture.left is None
        or picture.top is None
        or picture.width is None
        or picture.height is None
    ):
        raise ValueError("picture has no editable geometry")
    old_left = int(picture.left)
    old_top = int(picture.top)
    old_width = int(picture.width)
    old_height = int(picture.height)
    new_width = max(1, round(old_width * factor))
    new_height = max(1, round(old_height * factor))
    slide_width = int(prs.slide_width or 0)
    slide_height = int(prs.slide_height or 0)
    if (
        new_width > slide_width
        or new_height > slide_height
        or slide_width <= 0
        or slide_height <= 0
    ):
        raise ValueError("scaled picture is larger than the slide")
    left = old_left + (old_width - new_width) // 2
    top = old_top + (old_height - new_height) // 2
    left = max(0, min(slide_width - new_width, left))
    top = max(0, min(slide_height - new_height, top))
    picture.left = left
    picture.top = top
    picture.width = new_width
    picture.height = new_height
    prs.save(output)
    return {
        "slideIndex": slide_number,
        "pictureIndex": index,
        "scale": factor,
        "geometry": [left, top, new_width, new_height],
        "output": output,
    }


def replace_slide_image(
    source: str,
    output: str,
    slide_number: str,
    sources_path: str,
    alias: str,
):
    try:
        index = int(slide_number) - 1
    except ValueError as error:
        raise ValueError("slide number must be a positive integer") from error

    prs = Presentation(source)
    if index < 0 or index >= len(prs.slides):
        raise ValueError(
            f"slide number must be between 1 and {len(prs.slides)}"
        )

    sources_file = Path(sources_path).resolve()
    sources = json.loads(sources_file.read_text(encoding="utf-8"))
    asset = next(
        (
            item
            for item in sources.get("pdfAssets", [])
            if item.get("alias") == alias
        ),
        None,
    )
    if asset is None:
        raise ValueError(f"unknown source image alias: {alias}")
    image_file = (sources_file.parent / asset["file"]).resolve()
    if not image_file.is_file():
        raise ValueError(f"source image does not exist: {asset['file']}")

    slide = prs.slides[index]
    pictures = picture_shapes(slide)
    if len(pictures) != 1:
        raise ValueError(
            f"slide {index + 1} must contain exactly one picture; found {len(pictures)}"
        )

    replace_picture_shape(slide, pictures[0], image_file)

    prs.save(output)
    return {
        "slides": len(prs.slides),
        "output": output,
        "slide": index + 1,
        "alias": alias,
        "image": str(image_file),
    }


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
            image_value = item.get("image")
            image_alias = (
                image_value
                if isinstance(image_value, str)
                else image_value.get("alias") or image_value.get("source")
                if isinstance(image_value, dict)
                else None
            )
            image_crop = None
            if isinstance(image_value, dict) and image_value.get("crop"):
                crop = image_value["crop"]
                crop_values = [
                    float(crop.get("x", 0)),
                    float(crop.get("y", 0)),
                    float(crop.get("width", 0)),
                    float(crop.get("height", 0)),
                ]
                if (
                    any(value < 0 or value > 1 for value in crop_values)
                    or crop_values[2] < 0.02
                    or crop_values[3] < 0.02
                    or crop_values[0] + crop_values[2] > 1.000001
                    or crop_values[1] + crop_values[3] > 1.000001
                ):
                    raise ValueError(
                        "plan image crop must be a normalized box inside 0..1"
                    )
                image_crop = crop_values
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
                visible_width = (
                    image_width * image_crop[2] if image_crop else image_width
                )
                visible_height = (
                    image_height * image_crop[3] if image_crop else image_height
                )
                max_width, max_height = 6.25, 5.2
                image_ratio = visible_width / visible_height
                if image_ratio >= max_width / max_height:
                    picture_width = max_width
                    picture_height = max_width / image_ratio
                else:
                    picture_height = max_height
                    picture_width = max_height * image_ratio
                picture = slide.shapes.add_picture(
                    image_file,
                    Inches(12.35 - picture_width),
                    Inches(1.4),
                    width=Inches(picture_width),
                    height=Inches(picture_height),
                )
                if image_crop:
                    picture.crop_left = image_crop[0]
                    picture.crop_top = image_crop[1]
                    picture.crop_right = 1 - image_crop[0] - image_crop[2]
                    picture.crop_bottom = 1 - image_crop[1] - image_crop[3]
        notes = item.get("notes")
        if notes:
            slide.notes_slide.notes_text_frame.text = str(notes)
    prs.save(output)
    return {"slides": len(prs.slides), "output": output}


def print_help():
    print(
        """Forma native PPTX helper

Usage:
  python scripts/pptx_native.py --help
  python scripts/pptx_native.py inspect <pptx>
  python scripts/pptx_native.py inspect-targets <pptx>
  python scripts/pptx_native.py create-textless <input.pptx> <background.pptx>
  python scripts/pptx_native.py validate <pptx>
  python scripts/pptx_native.py build <template.pptx> <plan.json> <sources.json> <final.pptx>
  python scripts/pptx_native.py replace-image <pptx> <slide-number> <sources.json> <source-pdf-N> <output.pptx>
  python scripts/pptx_native.py replace-pictures <input.pptx> <output.pptx> <image-edits.json>
  python scripts/pptx_native.py extract-picture <pptx> <slide-index> <picture-index> <output.png>
  python scripts/pptx_native.py crop-picture <input.pptx> <slide-index> <picture-index> <x> <y> <width> <height> <output.pptx>
  python scripts/pptx_native.py resize-picture <input.pptx> <slide-index> <picture-index> <scale> <output.pptx>
  python scripts/pptx_native.py apply-edits <input.pptx> <output.pptx> <edits.json>
  python scripts/pptx_native.py create-template <output.pptx>

Template planning:
  Read task.md and sources.json, not the binary template.
  Put source-pdf-N aliases in plan.json image fields.
  Run build, then validate final.pptx, then submit through workspace_submit.
"""
    )


def main():
    if len(sys.argv) < 2 or sys.argv[1] in ("--help", "-h", "help"):
        print_help()
        return
    command = sys.argv[1]
    if command == "inspect":
        print(json.dumps(inspect_deck(sys.argv[2]), ensure_ascii=False))
    elif command == "inspect-targets":
        print(json.dumps(inspect_targets(sys.argv[2]), ensure_ascii=False))
    elif command == "create-textless":
        print(
            json.dumps(
                create_textless_preview(sys.argv[2], sys.argv[3]),
                ensure_ascii=False,
            )
        )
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
    elif command == "replace-image":
        print(
            json.dumps(
                replace_slide_image(
                    sys.argv[2],
                    sys.argv[3],
                    sys.argv[4],
                    sys.argv[5],
                    sys.argv[6],
                ),
                ensure_ascii=False,
            )
        )
    elif command == "replace-pictures":
        print(
            json.dumps(
                replace_pictures(sys.argv[2], sys.argv[3], sys.argv[4]),
                ensure_ascii=False,
            )
        )
    elif command == "extract-picture":
        print(
            json.dumps(
                extract_picture(
                    sys.argv[2],
                    sys.argv[3],
                    sys.argv[4],
                    sys.argv[5],
                ),
                ensure_ascii=False,
            )
        )
    elif command == "crop-picture":
        print(
            json.dumps(
                crop_picture(
                    sys.argv[2],
                    sys.argv[3],
                    sys.argv[4],
                    sys.argv[5],
                    sys.argv[6],
                    sys.argv[7],
                    sys.argv[8],
                    sys.argv[9],
                ),
                ensure_ascii=False,
            )
        )
    elif command == "resize-picture":
        print(
            json.dumps(
                resize_picture(
                    sys.argv[2],
                    sys.argv[3],
                    sys.argv[4],
                    sys.argv[5],
                    sys.argv[6],
                ),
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
        raise ValueError(
            f"unknown command: {command}. Run --help to list supported commands."
        )


if __name__ == "__main__":
    main()

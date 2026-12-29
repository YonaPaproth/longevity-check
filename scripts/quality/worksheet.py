#!/usr/bin/env python3
"""Turns an audit worksheet (JSON from `pnpm quality:audit prepare`) into Excel, and a filled Excel file back into JSON.

    python3 scripts/quality/worksheet.py write worksheet-NAME.json out.xlsx
    python3 scripts/quality/worksheet.py read filled.xlsx filled.json

Needs openpyxl. It judges nothing: `pnpm quality:audit compare` checks the answers.
"""
import csv
import hashlib
import json
import sys
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.properties import PageSetupProperties

ROOT = Path(__file__).resolve().parents[2]
YES = ["yes", "no", "cannot tell"]
# key, heading, width, choices (None = free text)
GIVEN = [("no", "No.", 6), ("ingredient", "Ingredient", 16), ("de", "German text on the page", 58), ("en", "English text on the page", 58), ("study", "Study the page cites", 36), ("pubmed", "PubMed", 12), ("fulltext", "Free full text", 12)]
ASKED = [
    ("right_publication", "1. Right publication?", 14, YES), ("statement_correct", "2. Statement correct?", 14, YES), ("languages_agree", "3. German and English say the same?", 16, YES),
    ("severity", "4. Worst severity", 12, ["none", "minor", "major", "critical"]), ("code", "5. Main defect code", 12, "codes"), ("more_codes", "Further codes", 12, None),
    ("problem", "6. What is wrong?", 40, None), ("source_passage", "7. Where in the source? (quote or section)", 40, None), ("read", "8. What did you read?", 14, ["full text", "abstract", "title only", "nothing found"]),
    ("sure", "9. How sure are you?", 12, ["sure", "fairly sure", "unsure"]), ("seen_before", "10. Seen this statement or a review of it before?", 16, ["yes", "no"]), ("minutes", "11. Minutes", 10, None), ("note", "Note", 30, None),
]
HEAD = 1
INTRO = [
    ("h", "Before you start"),
    ("p", "You have {n} study statements, drawn at random from all published ones. Please judge each one with the original study, not from memory."),
    ("p", "Work alone. Do not talk about the statements, do not open the other worksheet, and do not ask an AI, until both worksheets are finished."),
    ("p", "Do not fix anything on the site while you work. Exception: if something could harm a reader, report it at once, without discussing the other lines."),
    ("p", "You can stop at any time. Lines turn green when they are complete. Write down the minutes per line, including finding the paper."),
    ("h", "The three questions"),
    ("p", "1. Right publication? Does the link lead to the study that the statement is about? 'no' if it is another substance, question or study."),
    ("p", "2. Statement correct? Compare numbers, units, dose, group, people or animals, duration, result and direction. 'no' also if something is missing and a reader would therefore expect more benefit, more certainty or less risk than the study supports."),
    ("p", "3. German and English say the same? The same numbers, groups, direction and limitations. Style does not matter."),
    ("p", "'cannot tell' is a proper answer. Use it if only an abstract is available and it does not mention the point. If the full text is available and a study result is not in it, the answer is 'no'."),
    ("p", "Not an error: funding or design details that are missing, other results without effect, or slightly fewer people analysed, as long as the message stays the same. Put it under 'Note'."),
    ("h", "Severity, only if one answer is 'no'"),
    ("p", "critical: a reader could be harmed or would believe the opposite. Examples: wrong dose or unit, a result without effect shown as an effect, wrong publication."),
    ("p", "major: clearly wrong or misleading, without direct danger. Examples: wrong number or group, main result without effect left out."),
    ("p", "minor: wrong, but the message stays the same. Example: a detail in one language only."),
    ("p", "If there are several errors, give the worst severity and its code. Put the other codes under 'Further codes'."),
    ("h", "Defect codes"),
]


def full_text_links():
    with open(ROOT / "data/audit/fulltext-links.csv", encoding="utf-8", newline="") as f:
        return {r["pmid"]: r["link_url"] for r in csv.DictReader(f) if r["pmid"] and r["link_url"]}


def codes():
    kinds = {"study_identity", "study_statement", "study_translation"}
    defects = json.loads((ROOT / "data/quality/taxonomy.json").read_text(encoding="utf-8"))["defects"]
    return [(d["id"], d["name"]) for d in defects if d["opportunity"] in kinds]


def write(source, target):
    sheet = json.loads(Path(source).read_text(encoding="utf-8"))
    rows, links, known = sheet["rows"], full_text_links(), codes()
    book = Workbook()
    intro = book.active
    intro.title = "Start here"
    intro.column_dimensions["A"].width = 14
    intro.column_dimensions["B"].width = 100
    wrap = Alignment(wrap_text=True, vertical="top")
    intro["A1"], intro["A1"].font = f"Audit of {len(rows)} published statements, worksheet for {sheet['reviewer']}", Font(name="Calibri", size=16, bold=True)
    last = len(rows) + HEAD
    first, end = (get_column_letter(len(GIVEN) + i) for i in (1, len(ASKED)))
    done = get_column_letter(len(GIVEN) + len(ASKED) + 1)
    intro["A2"] = "Finished lines"
    intro["B2"] = f"=COUNTIF(Answers!{done}2:{done}{last},\"complete\")&\" of {len(rows)}\""
    at = 4
    for kind, text in INTRO:
        cell = intro.cell(at, 1, text.format(n=len(rows)))
        if kind == "h":
            intro.row_dimensions[at].height = 30
            cell.alignment = Alignment(vertical="bottom")
            cell.font = Font(name="Calibri", size=12, bold=True)
        else:
            intro.merge_cells(start_row=at, end_row=at, start_column=1, end_column=2)
            cell.alignment = wrap
            intro.row_dimensions[at].height = 15.5 * (1 + len(text) // 112)
        at += 1
    for code, name in known:
        intro.cell(at, 1, code).font = Font(name="Calibri", bold=True)
        intro.cell(at, 2, name)
        at += 1

    page = book.create_sheet("Answers")
    thin = Side(style="thin", color="D9D9D9")
    grid = Border(left=thin, right=thin, top=thin, bottom=thin)
    columns = [(h, w) for _, h, w in GIVEN] + [(h, w) for _, h, w, _ in ASKED] + [("Status", 12)]
    for i, (heading, width) in enumerate(columns, 1):
        cell = page.cell(HEAD, i, heading)
        asked = len(GIVEN) < i <= len(GIVEN) + len(ASKED)
        cell.font, cell.border = Font(name="Calibri", bold=True, color="FFFFFF"), grid
        cell.fill = PatternFill("solid", fgColor="1F5C4A" if asked else "595959")
        cell.alignment = Alignment(wrap_text=True, vertical="center")
        page.column_dimensions[get_column_letter(i)].width = width
    page.row_dimensions[HEAD].height = 64
    c = {key: get_column_letter(len(GIVEN) + i) for i, (key, *_) in enumerate(ASKED, 1)}
    for r, row in enumerate(rows, HEAD + 1):
        study, name = row["study"], row["ingredient"]
        pmid = str(study["pmid"] or "")
        values = [row["no"], name["de"] if name["de"] == name["en"] else f"{name['de']} / {name['en']}", row["de"], row["en"], f"{study['title']}\n{study['authors']}, {study['year']}"]
        for i, value in enumerate(values, 1):
            page.cell(r, i, value)
        # A page may give a PubMed link, another link or both. The reviewer checks the one a reader would follow.
        for i, (label, url) in enumerate([("open", study["url"] or (f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/" if pmid else None)), ("open", links.get(pmid))], len(GIVEN) - 1):
            cell = page.cell(r, i, label if url else "none")
            if url:
                cell.hyperlink, cell.font = url, Font(name="Calibri", color="0563C1", underline="single")
        need = [c[k] for k in ("right_publication", "statement_correct", "languages_agree", "severity", "read", "sure", "seen_before", "minutes")]
        some_no = f'COUNTIF({c["right_publication"]}{r}:{c["languages_agree"]}{r},"no")>0'
        page.cell(r, len(columns), f'=IF(COUNTA({",".join(f"{x}{r}" for x in need)})<{len(need)},"open",IF({some_no},IF(OR({c["severity"]}{r}="none",{c["code"]}{r}="",{c["problem"]}{r}=""),"check 4 to 6","complete"),IF(OR({c["severity"]}{r}<>"none",{c["code"]}{r}<>""),"check 4 to 6","complete")))')
        longest = max(len(row["de"]), len(row["en"]))
        page.row_dimensions[r].height = min(409, max(90, 15.5 * (2 + longest // 52)))
        for i in range(1, len(columns) + 1):
            page.cell(r, i).alignment, page.cell(r, i).border = wrap, grid
    for key, _, _, choices in ASKED:
        area = f"{c[key]}{HEAD + 1}:{c[key]}{last}"
        if choices:
            rule = DataValidation(type="list", formula1='"' + ",".join([x for x, _ in known] if choices == "codes" else choices) + '"', allow_blank=True, showErrorMessage=True, error="Please choose from the list.")
        elif key == "minutes":
            rule = DataValidation(type="decimal", operator="greaterThan", formula1="0", allow_blank=True, showErrorMessage=True, error="Please enter a number.")
        else:
            continue
        page.add_data_validation(rule)
        rule.add(area)
    page.conditional_formatting.add(f"A{HEAD + 1}:A{last}", FormulaRule(formula=[f'${done}{HEAD + 1}="complete"'], fill=PatternFill("solid", bgColor="C6E0B4")))
    page.conditional_formatting.add(f"{done}{HEAD + 1}:{done}{last}", FormulaRule(formula=[f'${done}{HEAD + 1}="complete"'], fill=PatternFill("solid", bgColor="C6E0B4")))
    page.conditional_formatting.add(f"{done}{HEAD + 1}:{done}{last}", FormulaRule(formula=[f'${done}{HEAD + 1}="check 4 to 6"'], fill=PatternFill("solid", bgColor="F8CBAD")))
    for each in (intro, page):
        each.page_setup.orientation, each.page_setup.paperSize, each.page_setup.fitToHeight = "landscape", 9 if each is intro else 8, 0
        each.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    page.print_title_rows = "1:1"
    page.freeze_panes = page.cell(HEAD + 1, 3)
    meta = book.create_sheet("meta")
    meta.sheet_state = "hidden"
    meta.append(["audit", sheet["audit"]])
    meta.append(["reviewer", sheet["reviewer"]])
    meta.append(["rows_sha256", digest(rows)])
    book.save(target)


def digest(rows):
    return hashlib.sha256(json.dumps([[r["no"], r["de"], r["en"]] for r in rows], ensure_ascii=False).encode()).hexdigest()


def read(source, target):
    book = load_workbook(source, data_only=True)
    page, meta = book["Answers"], {r[0]: r[1] for r in book["meta"].iter_rows(values_only=True)}
    rows, given = [], []
    for line in page.iter_rows(min_row=HEAD + 1, max_col=len(GIVEN) + len(ASKED), values_only=True):
        if line[0] is None:
            continue
        given.append({"no": int(line[0]), "de": line[2], "en": line[3]})
        answers = [x.strip() or None if isinstance(x, str) else x for x in line[len(GIVEN):]]
        rows.append({"no": int(line[0]), **{key: value for (key, *_), value in zip(ASKED, answers)}})
    given.sort(key=lambda r: r["no"])  # sorting the sheet by a column is fine, changing the texts is not
    if digest(given) != meta["rows_sha256"]:
        sys.exit("The statements in this file are not the ones that were handed out.")
    with open(target, "x", encoding="utf-8") as f:
        json.dump({"audit": meta["audit"], "reviewer": meta["reviewer"], "file_sha256": hashlib.sha256(Path(source).read_bytes()).hexdigest(), "rows": rows}, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[1] not in ("write", "read"):
        sys.exit(__doc__)
    {"write": write, "read": read}[sys.argv[1]](*sys.argv[2:])

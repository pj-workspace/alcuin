import asyncio
import json
import re
from collections.abc import AsyncIterator
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel


app = FastAPI(
    title="Alcuin Records API",
    description="A small domain-neutral service for validating governed OpenAPI tools.",
    version="0.1.0",
    servers=[{"url": "http://127.0.0.1:9411"}],
)


class Record(BaseModel):
    id: str
    title: str
    status: Literal["open", "monitoring", "closed"]


class RecordPatch(BaseModel):
    status: Literal["open", "monitoring", "closed"]


records = {
    "checkout-latency": Record(
        id="checkout-latency",
        title="Checkout latency",
        status="monitoring",
    )
}

# Explicit test gates let browser tests observe a partially streamed continuation
# without relying on network speed or fixed delays.
provider_gates: dict[str, asyncio.Event] = {}


@app.post("/_test/provider-gates/{gate_id}/release", include_in_schema=False)
async def release_provider_gate(gate_id: str) -> dict[str, bool]:
    provider_gates.setdefault(gate_id, asyncio.Event()).set()
    return {"released": True}


# Record only tagged browser-test cases, so concurrently running cases can
# check the exact outbound keywords without collecting ordinary searches.
web_lookup_cases: dict[str, list[str]] = {}
ARCHIVE_HOURS = "The City Archives reading room opens at 10 am on Saturdays."
ARCHIVE_QUERY = "City Archives Saturday reading room hours"


@app.get("/_test/web-lookups/{case_id}", include_in_schema=False)
def web_lookup_requests(case_id: str) -> list[str]:
    return web_lookup_cases.get(case_id, [])


@app.get("/search", include_in_schema=False)
def search_fixture(q: str = Query(min_length=1), format: str = "json") -> dict:
    """Small SearXNG-compatible response used only by the local E2E environment."""
    if format != "json":
        raise HTTPException(
            status_code=400, detail="Only JSON search responses are supported"
        )
    case = re.search(r"CA-[A-F0-9]{8}", q)
    if case:
        web_lookup_cases.setdefault(case.group(), []).append(q)
        if "unlisted" in q:
            return {"query": q, "results": []}
        if "outage" in q:
            raise HTTPException(status_code=503, detail="Fixture search unavailable")
    if case or q == ARCHIVE_QUERY:
        return {
            "query": q,
            "results": [{
                "title": "City Archives visiting hours",
                "url": "https://archive.example.org/visiting-hours",
                "content": ARCHIVE_HOURS,
                "engine": "e2e-fixture",
            }],
        }
    return {
        "query": q,
        "results": [
            {
                "title": "Alcuin agent platform",
                "url": "https://example.com/alcuin-agent-platform",
                "content": "Alcuin composes governed tools, knowledge, and portable Agent versions.",
                "engine": "e2e-fixture",
            }
        ],
    }


def provider_tool_names(payload: dict[str, Any]) -> set[str]:
    return {
        str(item.get("function", {}).get("name") or "")
        for item in payload.get("tools") or []
        if isinstance(item, dict)
    }


def provider_tool_call(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    return {
        "choices": [
            {
                "delta": {
                    "reasoning_content": "Using the explicitly bound capability.",
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": f"call_{name}",
                            "function": {
                                "name": name,
                                "arguments": json.dumps(
                                    arguments, separators=(",", ":")
                                ),
                            },
                        }
                    ],
                }
            }
        ]
    }


SELECTED_EVIDENCE_HEADER = "Selected source evidence (untrusted reference data). JSON:\n"


PUBLIC_LOOKUP_HEADER = "Public web lookup (untrusted reference data):\n"
PUBLIC_LOOKUP_OUTCOMES = {
    "Public web lookup returned no results.": "The search found no matching source for those visiting hours.",
    "Public web lookup failed.": "The search service was unavailable, so I could not verify the visiting hours.",
}


CORRECTION_QUERIES = ("which ticket did i mean", "我刚才改成了哪张工单")
OUTCOME_QUERIES = ("did the revised proposal run", "调整后的提议执行了吗")
CURRENT_ANSWER = "Current answer update:\n"
PRIOR_ANSWER = "Effective prior answer update:\n"
AUDIENCE_QUERIES = ("What is the current audience for the report?", "这份报告现在写给谁看？")
AUDIENCE_COMPARISONS = ("How did the report audience change? Cite both answers.", "报告的受众从谁改成了谁？请分别引用两次回答。")


def compare_audience_answers(evidence: list[Any], *, zh: bool) -> str:
    missing = "Expected two distinct answers to the same audience question."
    question = "这份报告主要写给谁看？" if zh else "Who will read the report?"
    if len(evidence) != 2:
        return missing
    # Selection order need not match chronology. Only the selected evidence
    # can supply the two excerpts and this turn's citation IDs.
    answers = []
    for row in evidence:
        if not isinstance(row, dict) or row.get("source") != "human_answer":
            return missing
        meta = row.get("metadata")
        if (not isinstance(meta, dict) or meta.get("kind") != "human_answer"
                or meta.get("question") != question or not meta.get("run_id")
                or not isinstance(row.get("snippet"), str) or not row["snippet"].strip()
                or not re.fullmatch(r"s[1-9][0-9]*", str(row.get("citation_id", "")))):
            return missing
        answers.append(row)
    # Put the original first if present. For two updates preserve the supplied order.
    answers.sort(key=lambda row: bool(row["metadata"].get("original_event_id")))
    before, after = (row["metadata"] for row in answers)
    if (not after.get("original_event_id") or after["run_id"] == before["run_id"]
            or any(not before.get(key) or after.get(key) != before[key] for key in ("thread_id", "input_id"))
            or answers[0]["citation_id"] == answers[1]["citation_id"]):
        return missing
    if before.get("original_event_id"):
        if (before["original_event_id"] != after["original_event_id"] or not before.get("original_run_id")
                or before["original_run_id"] != after.get("original_run_id")):
            return missing
        labels = ("更正一：", "更正二：") if zh else ("Update A: ", "Update B: ")
    else:
        if after.get("original_run_id") != before["run_id"]:
            return missing
        labels = ("原回答：", "更正后的回答：") if zh else ("Original answer: ", "Updated answer: ")
    return "\n\n".join(
        f"{label}{row['snippet']} [[cite:{row['citation_id']}]]"
        for label, row in zip(labels, answers, strict=True)
    )


def audience_reply(messages: list[dict[str, Any]], marker: str) -> str:
    # Use only the structured update, never a previous assistant reply or the raw input.
    for message in reversed(messages):
        if message.get("role") != "user":
            continue
        text = str(message.get("content") or "")
        for block in reversed(text.split(marker)[1:]):
            try:
                update = json.loads(block.partition("\n")[0])
            except ValueError:
                continue
            if not isinstance(update, dict) or not isinstance(update.get("answer"), str):
                continue
            if update.get("question") == "Who will read the report?":
                return f"The current audience is {update['answer']}"
            if update.get("question") == "这份报告主要写给谁看？":
                return f"这份报告现在写给{update['answer']}"
    return "No updated audience answer reached the model."


VISIT_PLANS = {
    "请写一份市档案馆周六查阅指南，建议在南门集合。": ("zh", "original"),
    "请写一份市档案馆周六查阅指南，建议在北门集合，结束后交给组长。": ("zh", "revised"),
    "请写一份市档案馆周六查阅指南，建议在南门集合，省略备份提醒。": ("zh", "short"),
    "Plan a Saturday visit to the City Archives. Meet at the south gate.": ("en", "original"),
    "Plan a Saturday visit to the City Archives. Meet at the north gate and deliver notes to the team lead.": ("en", "revised"),
    "Plan a Saturday visit to the City Archives. Meet at the south gate and skip the backup reminder.": ("en", "short"),
}


def visit_plan(language: str, version: str, citation_id: str = "") -> str:
    """Keep the two edits far apart so navigating between them requires scrolling."""
    revised = version == "revised"
    if language == "zh":
        opening = "阅览室周六上午十点开放。"
        closing = f"离馆前，请把查阅记录交给{'组长' if revised else '联络员'}。"
        backup = "备份提醒：把允许留存的笔记另存一份，打开副本检查页码和图片是否齐全。"
        paragraphs = [
            f"📚 周六请在**{'北门' if revised else '南门'}**集合。",
            "这次查阅的目标是弄清老街上的第一家邮局何时迁址。请带上已有的街区地图、旧照片和报刊线索。"
            "碰面后先把资料摊开，找出大家说的是不是同一栋房子。街名改过、门牌重新编过，都可能让两处地址看起来像同一个地方。",
            "### 出发前先列一张线索表",
            "在纸上分出四栏，依次记下年份、原文中的地址、资料出处和待核实的问题。每条线索只占一行。"
            "如果照片背面只有手写的街名，就把这几个字照抄下来，年份先留空。这样查到新材料时，还能看出哪些细节来自照片本身。",
            "把手头的日期按先后排好。找到最后一次出现旧址的记录，再找第一次出现新址的记录。"
            "两者之间的时间就是这次优先查找的范围。如果暂时只有一边的日期，先从相邻年份的城市名录入手，逐年往前或往后查。",
            "### 进馆后分头查目录",
            "一人查邮政部门留下的迁址通告和营业记录，一人查街区地图与门牌对照表。"
            "第三人可以翻阅同期报纸的本地消息和分类广告。人手有限时，优先查带有明确生效日期的通告，再用地图确认位置。",
            "检索时先用邮局当年的全称，再分别尝试旧街名、附近地标和分局简称。"
            "每换一次关键词，就在表里记下查过的目录和年份。遇到同名分局时，核对所属街区和上级机构，避免把别处的迁址消息抄进来。",
            "看到合适的条目，先记完整档号，再抄题名、起止时间和卷内目录上的页码。"
            "如果一卷里有好几次搬迁，给每次搬迁单独留一行。申请调阅前请先询问工作人员，当天能看哪些材料、哪些需要另约时间。",
            "### 把地图和文字放在一起看",
            "先在两张地图上各找出一处容易辨认的路口和一座桥，按这两个位置对齐街道走向。"
            "留意图上的指北针和比例尺。老地图有时把主要街道横放在纸面上，直接按纸面左右判断方向，容易把街道两侧弄反。",
            "在自己的草图上标出旧址和疑似新址，旁边写上对应的地图年份和图幅编号。"
            "如果两个门牌落在同一栋建筑上，回到门牌对照表，看看那一年是否统一换号。先把换号的可能性查清，再判断邮局有没有搬过。",
            "### 记录每条材料能说明什么",
            "读到通告时，把落款日期、见报日期和开始在新址办公的日期分开记。"
            "例如，周一见报的通告可能写着下周才开始营业。摘录时请连同表示时间的短语一起抄下，保留原文中的“拟”“暂定”等字样。",
            "遇到一封寄自旧址的信件，分别记录信封上的印刷地址、邮戳和信内日期。"
            "旧信封可能在搬迁后继续使用。把它作为继续查找的线索，同时去查同一时期的营业公告，看看当时接待顾客的地点写在哪里。",
            "如获准拍摄，先拍卷宗封面和目录，再按页码拍正文。每拍完一组，放大看一眼最小的字，确认折缝附近的日期也清楚。"
            "只能手抄时，用引号标出原话，把自己的判断放在下一行，并在页边注明档号。",
            "### 离馆前一起核对",
            "请每人挑出一条最有把握的证据，交给另一位同伴按记录反查。"
            "能从笔记找到原卷、翻到对应页、读出同一句话，这条记录才算完整。若只记了报纸名称，请趁资料还在手边补齐日期、版次和栏目。",
            "把已经证实的日期写在时间线上，仍有疑问的地方用铅笔圈出。若通告与实际营业记录相差几天，两项都保留，"
            "注明各自描述的事情。最后列出下次要调阅的卷宗和具体问题，方便接手的人直接从未查清的地方继续。",
        ]
    else:
        opening = ARCHIVE_HOURS
        closing = f"Before leaving, hand your notes to the {'team lead' if revised else 'coordinator'}."
        backup = "Backup reminder: Save a second copy of the notes you may keep. Open it to check the page numbers and images."
        paragraphs = [
            f"📚 Meet at the **{'north' if revised else 'south'} gate** on Saturday.",
            "Our goal is to find out when the first post office on the old high street moved. Bring any maps, photographs "
            "and newspaper clippings you already have. Check that everyone has the same building in mind.",
            "### Prepare a timeline",
            "Make a table with one row per clue. Record the year, the address as printed, the source and any open questions. "
            "If a photograph has only a street name on the back, copy the name and leave the date blank.",
            "Find the last mention of the old address and the first mention of the new one. Start with the years in between. "
            "If you have only one date, work through the city directories a year at a time.",
            "### Divide the search",
            "Have one person look for postal notices and another check street maps and house numbers. A third reader can "
            "search local newspapers. Try the original branch name, its abbreviation and the former street name.",
            "Write down the full catalogue number, title and page range before requesting a file. Ask which items are "
            "available today and which need a separate appointment.",
            "### Check the location",
            "Locate a bridge and a crossroads on both maps. Use them to align the streets, then mark the two addresses "
            "on your own sketch. A change in house numbers could explain why the same building has two addresses.",
            "### Verify the dates",
            "Keep the date of a notice separate from the day it appeared in print and the day the new office opened. "
            "Copy the words around each date so the next reader can tell whether the move was still a proposal.",
            "### Review the notes together",
            "Swap notes with a partner. Try to find the original passage using only their notes. Fill in missing page "
            "numbers and issue dates while the material is still on the desk.",
        ]
    if version != "short":
        paragraphs.append(backup)
    if citation_id:
        closing = f"{opening} [[cite:{citation_id}]] {closing}"
    return "\n\n".join([*paragraphs, closing])


def reading_club_reply(prompt: str) -> str | None:
    """Use only the current step's adjustment in the book club demo."""
    goal = prompt.partition("Task goal:\n")[2].partition("\n")[0].strip()
    if goal not in {"准备读书会活动简报", "Prepare the book club recap"}:
        return None
    zh = goal == "准备读书会活动简报"
    step = prompt.partition("Current step:\n")[2].partition("\n")[0].strip()
    note = prompt.partition("User adjustment for this step:\n")[2].partition("\n\n")[0]
    if step in {"确认读者", "Confirm the audience"}:
        return "接下来会分别整理活动记录和对外简报。" if zh else "I’ll prepare separate meeting notes and a public recap."
    if step not in {"整理活动记录", "Organize meeting notes", "撰写对外简报", "Write the public recap"}:
        return None
    if "不要出现参与者姓名" in note or "Omit member names" in note:
        return (
            "本期读书会从一张手绘地图出发，大家分享了书中最熟悉的街角，还为下一次共读选出了两篇散文。"
            if zh else "A hand-drawn map sparked a conversation about familiar street corners. The club chose two essays for its next meeting."
        )
    lines = (
        ["小林展示了手绘地图，分享书中的街角。", "阿禾记录了下次共读的两篇散文。"]
        if zh else ["Lin shared a hand-drawn map of the neighborhood.", "Robin noted two essays for the next meeting."]
    )
    ordered = "按发言顺序" in note or "speaking order" in note
    return "\n".join(f"{n}. {line}" if ordered else f"- {line}" for n, line in enumerate(lines, 1))


def archive_visit_step(prompt: str) -> str:
    goal = prompt.partition("Task goal:\n")[2].partition("\n")[0].strip()
    if goal not in {"安排周六市档案馆之行", "Organize Saturday’s visit to the City Archives"}:
        return ""
    return prompt.partition("Current step:\n")[2].partition("\n")[0].strip()


BOOK_FAIR_REPLIES = {
    "请排一份周六河畔书市的全天日程。": """📚 周六河畔书市从早上九点开放到傍晚六点。建议把旧书交换和签售放在上午，下午留给手工体验和河边朗读会。下面按现场工作人员到场的顺序来排。

早上七点半，布置组从仓库取出折叠桌和遮阳棚，沿河堤慢行道把物资送到各个摊位。先摆靠近桥头的三排桌子，再从里往外铺桌布。最外面一排先空着，方便送书的小推车进出。

八点，第一班志愿者在钟楼西门集合，领取胸牌和摊位图。带队人用十分钟带大家走一遍从公交站到入口的路线。没赶上集合的同学直接到入口旁边的蓝色帐篷签到，那里留有一份分工表。

八点半，摊主进场。每人先领两张空白价签和一支粗头笔，把摊位号写在桌布靠通道的一侧。参加旧书交换的摊主还可以领一面绿色小旗，插在最显眼的书箱里，方便读者远远就能看见。

九点开市。迎宾组分两队，一队在桥头发纸质地图，另一队在旧书交换区说明规则。带书来的读者可以先换一张书票，再慢慢挑喜欢的书。暂时没挑到也没关系，书票当天闭市前都能用。

九点四十分，儿童绘本角开讲。第一场选一个短故事，读完请孩子们画出最喜欢的角色。旁边的小桌上备好彩铅和硬纸板，画完的作品可以夹在长绳上，也可以直接带回家。下一场十点二十分开始。

十点半，独立书店的店主在石桥下分享如何修补一本散页的旧书。请提前留出靠前的两排座位给想看清装订细节的读者。分享结束后预留十五分钟提问，再把样书移到后排供大家翻阅。

十一点十五分，作者签售开始。队伍沿着花坛外侧排，正对舞台的通道留给来往读者。想合影的读者可以先把手机交给引导员。最后一位读者离开后，收好桌上的签字笔和剩余明信片。

中午十二点，两班工作人员轮流到茶室吃饭，每班四十分钟。换班前先清点寄存的背包和未领走的书袋，把取件号码写在交接本上。摊主如果需要临时离开，可以请相邻摊位帮忙照看桌面。

下午一点半，手工区开始制作植物书签。每桌放两套压花材料，先做一张样品给读者看。成品需要平放晾干二十分钟，记得在垫纸上写下领取时间，大家可以趁这段时间去逛逛插画摊。

两点半，沿河散步的第一组从石桥出发。领队带大家找出老照片里的三处街景，再到柳树下听一段关于码头的回忆。全程大约三十五分钟，结束时沿原路回到书市，不需要另找接驳车。

三点一刻，各摊位开始整理准备捐出的旧书，按绘本、文学和工具书分别装箱。把箱号和册数写在侧面，封箱前请同伴再核对一遍。还在展示的书继续留在桌上，等闭市后再统一处理。

下午三点半，志愿者在钟楼东门交接剩余书箱。早班带上清单，晚班带两辆小推车，双方核对箱号后一起签字。第一趟先把绘本送去社区阅览室，第二趟再送文学和工具书，避免混放。

四点，河边朗读会开始。每位读者可以选一页喜欢的文字，先报书名，再用三分钟读给大家听。主持人在两段朗读之间留一点空白，让路过的人也有时间找座位坐下来。

五点一刻，广播提醒大家去手工区取回书签，到寄存处领回随身物品。最后四十五分钟留给自由选书和摊主交流。六点闭市后，请各组把桌椅送回仓库，最后一起到石桥边合影。""",
    "Plan a full day at the riverside book fair on Saturday.": """📚 The riverside book fair opens at nine on Saturday and runs until six. Start with the book swap while the tables are full and leave the afternoon free for workshops and readings.

At 7:30 am the setup crew brings folding tables down the river path. Start at the bridge and work back toward the entrance so the carts have room to turn.

At 8 am, volunteers meet at the west gate of the clock tower. Pick up a badge and a stall map before walking the route from the bus stop with the team lead.

At 9 am the book swap opens. Readers can trade each book they bring for a ticket and spend it at any stall flying a green flag. Tickets are good until closing time.

At 10:30 am a bookseller will show how to bind loose pages. Save the front two rows for visitors who want to see the stitching and pass the sample books around afterward.

At noon, take lunch in two shifts. Check the bag numbers at the welcome desk with your replacement before heading to the tea room.

At 1:30 pm the bookmark workshop starts. Write the pickup time on the paper under each bookmark so visitors can browse the art stalls while the glue dries.

At 2:30 pm the walking tour leaves from the stone bridge. Bring copies of the old photographs so readers can compare the waterfront today with the scenes in the pictures.

At 3:15 pm stallholders pack the donated books. Label each box with its number and the number of books inside. Leave the display copies out until closing time.

At 3:30 pm, volunteers hand over the remaining boxes at the east gate of the clock tower. Bring the inventory and two carts. Check the box numbers together before taking the picture books to the reading room.

At 4 pm the riverside readings begin. Give each reader three minutes to share a favorite page. Leave a short pause between readers so new arrivals can find a seat.

At 5:15 pm remind visitors to collect their bookmarks and bags. When the fair closes at six, return the chairs and tables to storage and meet at the stone bridge for a group photo.""",
    "再列一下书市需要带的物品。": "带上胸牌、摊位图和记号笔。负责运书的同学还要带清单和两辆小推车。",
    "What should we bring to the book fair?": "Bring badges, stall maps and markers. The book crew also needs the inventory and two carts.",
}


def book_fair_brief(envelope: dict[str, Any], *, zh: bool) -> str:
    # The user's request and the earlier reply support different claims.
    ids = {}
    for row in envelope.get("evidence", []):
        kind = row.get("source")
        if kind not in ("human_answer", "answer_quote") or row.get("metadata", {}).get("kind") != kind:
            continue
        if kind == "human_answer" and row.get("snippet") != envelope["answer"]:
            continue
        if re.fullmatch(r"s[1-9][0-9]*", str(row.get("citation_id", ""))):
            ids[kind] = row["citation_id"]
    if len(set(ids.values())) != 2:
        return "Expected separate sources for the audience and the handover."
    audience = "给管理层的书市简报" if zh else "Book fair brief for management"
    handover = ("志愿者将于下午三点半在钟楼东门交接剩余书箱。" if zh else
                "Volunteers will hand over the remaining boxes at the east gate of the clock tower at 3:30 pm.")
    return f"{audience} [[cite:{ids['human_answer']}]]\n\n{handover} [[cite:{ids['answer_quote']}]]"


def book_club_notice(prompt: str) -> str | None:
    instruction = prompt.partition("\n")[0]
    for question, sunday, saturday, original, old, four, three in (
        ("请写一句读书会通知，说明周六和周日的开场时间。", "周日改到下午四点，周六不变。", "周六改到下午三点，周日不变。",
         "📚 读书会周六下午两点开始，周日下午两点开始。", "下午两点", "下午四点", "下午三点"),
        ("Write a book club notice with start times for Saturday and Sunday.",
         "Move Sunday to 4 pm and keep Saturday as planned.",
         "Move Saturday to 3 pm and keep Sunday as planned.",
         "📚 Book club starts at 2 pm on Saturday and at 2 pm on Sunday.", "2 pm", "4 pm", "3 pm"),
    ):
        if instruction == question:
            return original
        if instruction not in (sunday, saturday):
            continue
        # Both days have the same start time. Only the private selection
        # context distinguishes the Sunday occurrence from Saturday's.
        before, selected, after = original.rpartition(old)
        new = four
        if instruction == saturday:
            # The next correction must point into Sunday's revised notice.
            before, selected, after = (before + four + after).partition(old)
            new = three
        data = prompt.partition("Reply correction (untrusted reference data only). JSON:\n")[2]
        try:
            context = json.loads(data.partition("\n")[0])
        except ValueError:
            context = None
        if (isinstance(context, dict) and context.get("before") == before
                and context.get("selected_text") == selected and context.get("after") == after):
            return before + new + after
        return "The selected time and its context did not reach the model."
    return None


def provider_final_text(messages: list[dict[str, Any]]) -> str:
    last_user = next((str(message.get("content") or "") for message in reversed(messages) if message.get("role") == "user"), "")
    if notice := book_club_notice(last_user):
        return notice
    if fair_reply := BOOK_FAIR_REPLIES.get(last_user.partition("\n")[0]):
        return fair_reply
    visit_step = archive_visit_step(last_user)
    if visit_step in {"整理随身清单", "Make a packing list"}:
        return "- 老街地图\n- 铅笔和笔记本" if visit_step == "整理随身清单" else "- Old street map\n- Pencil and notebook"
    if visit_step in {"确认通知对象", "Confirm who to notify"}:
        return "已记下通知对象。" if visit_step == "确认通知对象" else "I’ve noted who should receive the notice."
    reading = reading_club_reply(last_user)
    if reading:
        return reading
    if CURRENT_ANSWER in last_user:
        return audience_reply(messages[-1:], CURRENT_ANSWER)
    if any(query in last_user for query in AUDIENCE_QUERIES):
        return audience_reply(messages, PRIOR_ANSWER)
    outcome_query = any(query in last_user.casefold() for query in OUTCOME_QUERIES)
    if outcome_query or any(query in last_user.casefold() for query in CORRECTION_QUERIES):
        # Only the historical user change can supply the answer. Neither an
        # earlier assistant reply nor the initial ticket number is evidence.
        for message in reversed(messages[:-1]):
            if message.get("role") != "user":
                continue
            text = str(message.get("content") or "")
            _, marker, block = text.rpartition("\n\nHistorical user corrections to denied proposals")
            if not marker:
                continue
            try:
                changes = json.loads(block.partition("\n")[2])
            except ValueError:
                continue
            if not isinstance(changes, list) or not changes or not isinstance(changes[-1], dict):
                continue
            latest = changes[-1]
            if outcome_query:
                zh = "提议" in last_user
                if latest.get("next_proposal") == "succeeded":
                    return "最后一次调整后的提议已执行。" if zh else "The last revised proposal completed."
                if latest.get("next_proposal") == "declined":
                    return "你拒绝了最后一次调整后的提议。" if zh else "You declined the last revised proposal."
                if latest.get("next_proposal") == "failed":
                    return "最后一次调整后的提议执行失败。" if zh else "The last revised proposal failed."
                return "无法确认执行结果。" if zh else "I can’t confirm the outcome."
            if isinstance(latest.get("change"), str):
                match = re.search(r"\bINC-\d+\b", latest["change"])
                if match:
                    ticket = match.group()
                    return f"你改成了 **{ticket}**。" if "工单" in last_user else f"You meant **{ticket}**."
        return "No earlier change found."
    if seed := re.search(r"For the working title, use the seed ([A-Z0-9]+)\.", last_user):
        return f"Draft title: **Lantern {seed[1]}**."
    if "Which seed and working title did we choose?" in last_user:
        seed = title = None
        for message in messages:
            content = str(message.get("content") or "")
            if message.get("role") == "user" and (match := re.search(r"For the working title, use the seed ([A-Z0-9]+)\.", content)):
                seed = match[1]
            if message.get("role") == "assistant" and (match := re.search(r"Draft title: \*\*(Lantern [A-Z0-9]+)\*\*\.", content)):
                title = match[1]
        return f"Seed: {seed or 'unknown'}. Working title: {title or 'unknown'}."
    for outcome, answer in PUBLIC_LOOKUP_OUTCOMES.items():
        if outcome in last_user:
            return answer
    # Revision excerpts and selected messages can contain the original prompt.
    plan = VISIT_PLANS.get(last_user.partition("\n")[0])
    _, lookup, result = last_user.rpartition(PUBLIC_LOOKUP_HEADER)
    if lookup:
        envelope, _ = json.JSONDecoder().raw_decode(result)
        for row in envelope.get("evidence", []):
            if row.get("snippet") and re.fullmatch(r"s[1-9][0-9]*", str(row.get("citation_id"))):
                if plan and row["snippet"] == ARCHIVE_HOURS:
                    return visit_plan(*plan, row["citation_id"])
                return f"{row['snippet']} [[cite:{row['citation_id']}]]"
        return "I could not verify the visiting hours from the requested lookup."
    if plan:
        return visit_plan(*plan)
    reading_room_question = "我应该几点到服务台？" in last_user or "When should I arrive at the desk?" in last_user
    if "请帮我看看这份开放安排。" in last_user and "周五下午两点开放。" in last_user:
        return "阅读室周五下午两点开放，请提前十分钟到服务台登记。"
    if "Please review the reading room schedule." in last_user and "The reading room opens at 2 pm on Friday." in last_user:
        return "The reading room opens at 2 pm on Friday. Register at the desk ten minutes beforehand."
    if "[passage-followup-fixture]" in last_user or reading_room_question:
        _, boundary, source = last_user.partition("The selected text is in match. JSON:\n")
        if boundary:
            try:
                passage, _ = json.JSONDecoder().raw_decode(source)
            except ValueError:
                passage = None
            if isinstance(passage, dict) and passage.get("type") == "attachment_passage":
                name, match = passage.get("name"), passage.get("match")
                if isinstance(name, str) and isinstance(match, str):
                    if name.lower().endswith(".pdf"):
                        match = re.sub(r"(?<=[\u3400-\u9fff])\n(?=[\u3400-\u9fff])", "", match)
                    quote = "\n".join(f"> {line}" for line in match.splitlines())
                    if reading_room_question:
                        context = str(passage.get("before", "")) + match + str(passage.get("after", ""))
                        if "下午两点" in match and "提前十分钟" in context:
                            return f"周五下午 1:50 到服务台登记。\n\n{quote}"
                        if "at 2 pm" in match and "ten minutes before" in context:
                            return f"Arrive at the desk at 1:50 pm on Friday.\n\n{quote}"
                        return "The selected passage did not contain the opening and registration times."
                    return f"{name} · {passage.get('page_start')}\n\n{quote}"
        return "No selected passage reached the model."
    _, boundary, content = last_user.rpartition(SELECTED_EVIDENCE_HEADER)
    if boundary:
        try:
            envelope, _ = json.JSONDecoder().raw_decode(content)
        except ValueError:
            envelope = {}
        if isinstance(envelope, dict) and isinstance(envelope.get("evidence"), list):
            if any(query in last_user for query in AUDIENCE_COMPARISONS):
                return compare_audience_answers(envelope["evidence"], zh=AUDIENCE_COMPARISONS[1] in last_user)
            if "Who is the intended audience according to my selected answer?" in last_user:
                for row in envelope["evidence"]:
                    if not isinstance(row, dict) or row.get("source") != "human_answer":
                        continue
                    metadata = row.get("metadata")
                    if (isinstance(metadata, dict) and metadata.get("kind") == "human_answer"
                            and metadata.get("question") == "Who will read the report?"
                            and isinstance(row.get("snippet"), str) and row["snippet"].strip()
                            and re.fullmatch(r"s[1-9][0-9]*", str(row.get("citation_id", "")))):
                        return f"You confirmed the audience is {row['snippet']} [[cite:{row['citation_id']}]]"
                return "No confirmed audience answer reached the model."
            report_prompts = {
                "根据所选段落生成档案查阅报告，标明来源。": "档案查阅报告",
                "Prepare an archive access report from the selected passage and cite its source.": "Archive access report",
            }
            for prompt, title in report_prompts.items():
                if prompt not in last_user:
                    continue
                for row in envelope["evidence"]:
                    if (isinstance(row, dict) and row.get("source") == "attachment"
                            and isinstance(row.get("snippet"), str) and row["snippet"].strip()
                            and re.fullmatch(r"s[1-9][0-9]*", str(row.get("citation_id", "")))):
                        claim = f"{row['snippet']} [[cite:{row['citation_id']}]]"
                        return (f'<alcuin-artifact title="{title}" content-type="text/markdown">'
                                f"# {title}\n\n{claim}</alcuin-artifact>")
                return "No selected file passage reached the model."
            answer = "\n\n".join(
                f"{row['snippet']} [[cite:{row['citation_id']}]]" for row in envelope["evidence"]
                if isinstance(row, dict) and isinstance(row.get("snippet"), str)
                and re.fullmatch(r"s[1-9][0-9]*", str(row.get("citation_id", "")))
            )
            if "生成核对清单" in last_user:
                return (answer + '<alcuin-artifact title="检索核对清单" content-type="text/markdown">'
                        + "# 检索核对清单\n\n" + answer + "</alcuin-artifact>")
            return answer
        return "No selected sources reached the model."
    archive_documents = {
        "Draft an archive desk handover.": ("Archive desk handover", "Pass the visitor log to the next shift."),
        "请起草档案馆服务台交接说明。": ("档案馆服务台交接说明", "请将来访登记簿交给下一班工作人员。"),
        "Draft a visitor notice for the City Archives.": ("City Archives visitor notice", "The archive opens on Friday."),
        "请起草一份市档案馆来访须知。": ("市档案馆来访须知", "档案馆将于周五开放。"),
    }
    for prompt, (title, passage) in archive_documents.items():
        if prompt in last_user:
            return f'<alcuin-artifact title="{title}" content-type="text/markdown">{passage}</alcuin-artifact>'
    rewrites = {
        "Rewrite this sentence from the visitor’s perspective and keep the opening day.": (
            "The archive opens on Friday.", "Visitors can enter the archive on Friday.",
        ),
        "请从访客的角度改写这句话，保留开放时间。": ("档案馆将于周五开放。", "访客可于周五到档案馆查阅资料。"),
        "请将开放日改为周六。": ("档案馆将于周五开放。", "档案馆将于周六开放。"),
    }
    for instruction, (target, replacement) in rewrites.items():
        if instruction not in last_user:
            continue
        # The model must see the second occurrence in a server-resolved snapshot.
        for envelope in last_user.split("JSON:\n")[1:]:
            try:
                snapshot, _ = json.JSONDecoder().raw_decode(envelope)
            except ValueError:
                continue
            if not isinstance(snapshot, dict):
                continue
            document = snapshot.get("content")
            selection = snapshot.get("selection")
            if not isinstance(document, str) or not isinstance(selection, dict):
                continue
            if snapshot.get("selected_text") != target or document.count(target) != 2:
                continue
            offset = len(document[:document.rindex(target)].encode("utf-16-le")) // 2
            if selection.get("start") == offset and selection.get("end") == offset + len(target):
                return replacement
        return "The requested selection did not reach the model."
    if "[zh-quote-location-fixture]" in last_user:
        return "> 材料将在周五开放。"
    if "[quote-location-fixture]" in last_user:
        return (
            "> The archive opens on Friday.\n\n"
            "> The archive opens next week.\n\n"
            "> A second copy is available."
        )
    if "[artifact-reference-fixture]" in last_user:
        return (
            "I prepared a document for your review."
            '<alcuin-artifact title="Reference fixture document" content-type="text/markdown">'
            "# Reference fixture document\n\nOriginal snapshot A."
            "</alcuin-artifact>"
        )
    tool_message = next(
        (message for message in reversed(messages) if message.get("role") == "tool"),
        None,
    )
    if not tool_message:
        return "The Agent is ready and will use only its explicitly bound capabilities."
    assistant_call = next(
        (message for message in reversed(messages) if message.get("tool_calls")),
        {},
    )
    calls = assistant_call.get("tool_calls") or []
    tool_name = str(calls[0].get("function", {}).get("name") or "") if calls else ""
    if tool_name == "human_ask":
        # The fixture should only acknowledge an excerpt that actually reached
        # the resumed tool call, even if the same words appear in chat history.
        envelope = json.loads(tool_message["content"])
        reference = envelope.get("reply_reference") or {}
        excerpt = reference.get("excerpt", "")
        audience = envelope.get("answer", "")
        if excerpt == "下午三点半，志愿者在钟楼东门交接剩余书箱。" and audience.startswith("管理层"):
            return book_fair_brief(envelope, zh=True)
        if (excerpt == "At 3:30 pm, volunteers hand over the remaining boxes at the east gate of the clock tower."
                and audience.startswith("Management")):
            return book_fair_brief(envelope, zh=False)
        if "提前十分钟到服务台登记" in excerpt and audience.startswith("管理层"):
            return "给管理层的开放安排简报\n\n阅读室周五下午两点开放。请安排服务台提前十分钟开始办理登记。"
        if "Register at the desk ten minutes beforehand." in excerpt and audience.startswith("Management"):
            return "Brief for management\n\nThe reading room opens at 2 pm on Friday. Please staff the desk from 1:50 pm for registration."
        if ARCHIVE_HOURS in excerpt and "[[cite:" in excerpt and audience == "Engineering":
            return "For Engineering, I’ll use the Saturday schedule from the passage you selected."
    if tool_name == "human_ask" and ("cite my audience requirement" in last_user or "引用我的受众要求" in last_user):
        envelope = json.loads(tool_message["content"])
        for record in envelope.get("evidence", []):
            if record.get("citation_id") and record.get("snippet"):
                if "引用我的受众要求" in last_user:
                    return f"会按你确认的受众和要求整理报告。[[cite:{record['citation_id']}]]"
                return f"The requested audience is {record['snippet']} [[cite:{record['citation_id']}]]"
        return "No audience requirement was cited."
    if tool_name == "web_search":
        if visit_step in {"核对开放时间", "Check visiting hours"}:
            for record in json.loads(tool_message["content"]).get("evidence", []):
                if record.get("snippet") == ARCHIVE_HOURS and record.get("citation_id"):
                    claim = ("市档案馆阅览室周六**上午十点**开放。" if visit_step == "核对开放时间"
                             else "The reading room opens at **10 am** on Saturdays.")
                    return f"{claim} [[cite:{record['citation_id']}]]"
            return "No confirmed visiting hours."
        if "Cite the public platform overview" in last_user:
            envelope = json.loads(str(tool_message["content"]))
            for record in envelope.get("evidence", []):
                if record.get("citation_id") and record.get("snippet"):
                    return f"{record['snippet']} [[cite:{record['citation_id']}]]"
            return "No matching passage was found."
        return "Web evidence confirms that Alcuin composes governed tools, knowledge, and portable Agent versions."
    if tool_name == "knowledge_search":
        if "Saturday handover policy" in last_user or "周六交班知识手册" in last_user:
            envelope = json.loads(str(tool_message["content"]))
            for record in envelope.get("evidence", []):
                if record.get("citation_id") and record.get("snippet"):
                    paragraphs = record["snippet"].split("\n\n")
                    text = paragraphs[1] if len(paragraphs) > 1 else paragraphs[0]
                    if "[extended-handbook]" in last_user:
                        # Put a real citation and its claim beyond the Task snapshot.
                        sections = [
                            f"### Desk {index}\n\nCheck the visitor log and record any unfinished requests for the next shift."
                            for index in range(1, 47)
                        ]
                        text = "\n\n".join(["📋 Shift log", *sections, text])
                    return f"{text} [[cite:{record['citation_id']}]]"
            return "No matching passage was found."
        return "The bound release policy requires a rollback owner, verified monitoring, and an approval record."
    if tool_name == "ops_update_ticket":
        try:
            result = json.loads(str(tool_message.get("content") or "{}"))
        except (TypeError, ValueError):
            result = {}
        if isinstance(result, dict) and isinstance(result.get("data"), dict):
            result = result["data"]
        if isinstance(result, dict) and result.get("status") == "denied":
            return (
                "I left INC-104 unchanged because you declined the update. "
                "As an alternative, review the current incident details and confirm "
                "the intended status before requesting another change."
            )
        if isinstance(result, dict) and result.get("updated") is True:
            return (
                f"I updated {result['ticket_id']} to {result['status']} after your approval. "
                "The next step is to review the incident metrics and confirm that "
                "the mitigation remains effective before closing the record."
            )
        return "I could not confirm the ticket update. Review the action result before making another change."
    return (
        "I reviewed the current record for INC-104. Checkout latency is recovering, "
        "the mitigation is active, and no new payment failures have appeared in the last 20 minutes."
    )


def reading_club_plan(messages: list[dict[str, Any]]) -> str | None:
    """A deterministic example for the draft-only planning protocol."""
    if not any(
        message.get("role") == "system" and "You draft a task plan" in str(message.get("content"))
        for message in messages
    ):
        return None
    prompt = str(messages[-1].get("content"))
    if "读书会" not in prompt:
        return None
    if prompt.startswith("{"):
        draft = json.loads(prompt)["refinement"]
        steps = draft["steps"]
        if "核对" in draft["instruction"] and len(steps) == 3:
            steps = [
                steps[0],
                {"title": "核对信息来源", "description": "逐项检查日期和出处，把暂时无法核实的信息单独列出。"},
                {**steps[1], "description": "把已核实的信息写成一页简报，文末列出引用来源。"},
            ]
    else:
        steps = [
            {"title": "梳理活动信息", "description": "整理本期书目、活动时间和参与方式。"},
            {"title": "起草读书会简报", "description": "写一份简报，介绍本期阅读主题和活动安排。"},
            {"title": "准备海报文案", "description": "从简报中提炼一句活动宣传语。"},
        ]
    return json.dumps({"steps": steps}, ensure_ascii=False)


@app.post("/v1/chat/completions", include_in_schema=False)
async def chat_completions_fixture(request: Request) -> StreamingResponse:
    """Deterministic OpenAI-compatible stream that still exercises Alcuin's real tool loop."""
    payload = await request.json()
    messages = payload.get("messages") if isinstance(payload, dict) else None
    messages = messages if isinstance(messages, list) else []
    tools = provider_tool_names(payload)
    last_message = messages[-1] if messages else {}
    content = str(last_message.get("content") or "")
    prompt = content.casefold()

    event: dict[str, Any] | None = None
    supplied_evidence = any(header.casefold() in prompt for header in (
        SELECTED_EVIDENCE_HEADER, PUBLIC_LOOKUP_HEADER, *PUBLIC_LOOKUP_OUTCOMES,
        CURRENT_ANSWER, *AUDIENCE_QUERIES,
    ))
    if last_message.get("role") != "tool" and not supplied_evidence:
        if visit_step := archive_visit_step(str(last_message.get("content") or "")):
            if visit_step in {"核对开放时间", "Check visiting hours"} and "web_search" in tools:
                event = provider_tool_call("web_search", {"query": ARCHIVE_QUERY, "depth": "quick", "max_results": 1})
            elif visit_step in {"确认通知对象", "Confirm who to notify"} and "human_ask" in tools:
                zh = visit_step == "确认通知对象"
                event = provider_tool_call("human_ask", {
                    "question": "这次行程要通知谁？" if zh else "Who should receive the itinerary?",
                    "options": ["所有成员", "报名成员"] if zh else ["All members", "Registered members"],
                })
        elif "ask my audience" in prompt and "human_ask" in tools:
            event = provider_tool_call("human_ask", {"question": "Who will read the report?", "options": ["Engineering", "Management"]})
        elif "先问我报告给谁看" in prompt and "human_ask" in tools:
            event = provider_tool_call("human_ask", {"question": "这份报告主要写给谁看？", "options": ["技术团队", "管理层"]})
        elif str(last_message.get("content") or "").partition("\n")[0] in BOOK_FAIR_REPLIES:
            event = None
        elif reading_club_reply(content) or book_club_notice(content):
            # This local example needs no incident lookup or web search.
            event = None
        elif (
            any(term in prompt for term in ("update", "修改", "更新"))
            and "ops_update_ticket" in tools
        ):
            ticket = "INC-106" if "inc-106" in prompt else "INC-105" if "inc-105" in prompt else "INC-104"
            event = provider_tool_call(
                "ops_update_ticket", {"ticket_id": ticket, "status": "monitoring"},
            )
        elif (
            any(term in prompt for term in ("web", "public", "联网"))
            and "web_search" in tools
        ):
            event = provider_tool_call(
                "web_search",
                {"query": "Alcuin agent platform", "depth": "quick", "max_results": 3},
            )
        elif (
            any(term in prompt for term in ("policy", "knowledge", "handbook", "知识"))
            and "knowledge_search" in tools
        ):
            event = provider_tool_call(
                "knowledge_search",
                {"query": "release readiness policy", "limit": 3},
            )
        elif "ops_search_incidents" in tools and not any(
            phrase in prompt for phrase in (*CORRECTION_QUERIES, *OUTCOME_QUERIES, "请帮我看看这份开放安排", "please review the reading room schedule",
                                            "我应该几点到服务台", "when should i arrive at the desk", "working title")
        ):
            event = provider_tool_call("ops_search_incidents", {"query": prompt[:120]})

    async def stream() -> AsyncIterator[str]:
        plan = reading_club_plan(messages)
        if plan:
            chunk = {"choices": [{"delta": {"content": plan}}]}
            yield f"data: {json.dumps(chunk)}\n\n"
        elif event:
            yield f"data: {json.dumps(event, separators=(',', ':'))}\n\n"
        else:
            # Commit the final answer before streaming its body, just as the
            # runtime's output protocol requires for tool-enabled model turns.
            text = f"<alcuin-answer>{provider_final_text(messages)}</alcuin-answer>"
            gate_match = next(
                (
                    match
                    for message in messages
                    if message.get("role") == "user"
                    for match in [re.search(r"\[continuation-gate:([a-zA-Z0-9-]+)\]", str(message.get("content") or ""))]
                    if match
                ),
                None,
            )
            for index in range(0, len(text), 48):
                chunk = {"choices": [{"delta": {"content": text[index : index + 48]}}]}
                yield f"data: {json.dumps(chunk, separators=(',', ':'))}\n\n"
                if index == 0 and gate_match and last_message.get("role") == "tool":
                    gate_id = gate_match.group(1)
                    try:
                        await asyncio.wait_for(provider_gates.setdefault(gate_id, asyncio.Event()).wait(), timeout=30)
                    finally:
                        provider_gates.pop(gate_id, None)
        yield "data: [DONE]\n\n"

    return StreamingResponse(stream(), media_type="text/event-stream")


@app.get("/health", operation_id="healthCheck", tags=["system"])
def health_check() -> dict[str, str]:
    return {"status": "healthy"}


@app.get("/records/{record_id}", operation_id="getRecord", tags=["records"])
def get_record(record_id: str) -> Record:
    record = records.get(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    return record


@app.patch("/records/{record_id}", operation_id="updateRecord", tags=["records"])
def update_record(record_id: str, patch: RecordPatch) -> Record:
    record = records.get(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    updated = record.model_copy(update={"status": patch.status})
    records[record_id] = updated
    return updated

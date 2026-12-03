# Generator for the DRAFT S2 seed files. Writes SQL text only. It never connects to any database.
# Source: the owner-approved first version of the walkthrough item list (Walkthrough Hint List page), with two edits:
#   (a) Resident scorecard item 7: no walkthrough overlaps (rating only)
#   (b) Staff scorecard item 3: starts as N/A (per-item setting)
import os, sys

OUT = sys.argv[1]
CAT = {"MAINT": "maintenance", "MAR": "medications", "SHOP": "shopping", "CLEAN": "cleaning",
       "SAFE": "safety", "FILES": "files", "CARE": "resident_care", "TRAIN": "training"}
SEC = {"P": ("physical_plant", "Physical Plant", 0), "F": ("forms", "Forms", 400),
       "C": ("resident_care", "Resident Care", 500), "R": ("resident_check", "Resident Check", 700)}

# code, label, cat, urgent, find_it_first, per_person, force_urgent, looks, check, then
I = []
def add(code, label, cat, urgent, looks, check, then, find=False, per=False, force=False):
    I.append((code, label, cat, urgent, find, per, force, looks, check, then))

# ---- A. Physical Plant (37 + P40; P15 and P16 removed) ----
add("P01", "Facility has valid license posted (note date)", "SAFE", False, "No license on the wall, or one that is old.", "Valid license is posted where visitors can see it. Write the date in the note.", "Photo of the license. Task to Safety and compliance.")
add("P02", "Hospice Waiver posted (see license)", "SAFE", False, "Waiver missing from the wall or not matching the license.", "Waiver is posted next to the license.", "Photo. Task to Safety and compliance.")
add("P03", "Facility has valid admin certificate posted (note expiration date)", "SAFE", False, "No certificate, or the date has passed.", "Certificate is posted. Write the expiration date in the note.", "Photo of the certificate. Task to Safety and compliance.")
add("P04", "Resident Rights posted", "SAFE", False, "Poster missing, torn or hidden.", "Current poster at eye level.", "Photo of where it should be. Task to Safety and compliance.")
add("P05", "LIC 500 posted and updated", "SAFE", False, "Missing or out of date.", "Current LIC 500 on the wall.", "Photo. Task to Safety and compliance.")
add("P06", "Current Minimum Wage poster posted", "SAFE", False, "Old-year poster or none.", "This year's poster is up.", "Photo. Task to Safety and compliance.")
add("P07", "Rights to Resident Council posted", "SAFE", False, "Missing.", "Poster is posted.", "Photo. Task to Safety and compliance.")
add("P08", "Theft and Loss poster posted", "SAFE", False, "Missing.", "Poster is posted.", "Photo. Task to Safety and compliance.")
add("P09", "Licensing Complaint poster (20x22) posted", "SAFE", False, "Missing or the wrong size.", "Full-size poster is up.", "Photo. Task to Safety and compliance.")
add("P10", "Ombudsman poster posted", "SAFE", False, "Missing.", "Poster is posted.", "Photo. Task to Safety and compliance.")
add("P11", "Emergency Disaster Plan (LIC 610e) posted", "SAFE", False, "No plan on the wall, or an old copy.", "Plan is posted and readable.", "Photo. Task to Safety and compliance.")
add("P12", "Sample menu posted", "SAFE", False, "No menu, or last month's.", "Menu is posted and current.", "Photo. Task to Safety and compliance.")
add("P13", "Sample activity schedule posted", "SAFE", False, "No schedule, or an old one.", "Schedule is posted and current.", "Photo. Task to Safety and compliance.")
add("P14", "Check home phone to make sure it's working", "MAINT", False, "No dial tone, dead handset, can't call out.", "Pick it up and make a test call. If it fails: base plugged in, handset battery charged, phone cord.", "Photo of the phone. Dead batteries: Shopping. Anything else: repair task to Maintenance.")
add("P17", "Fire escape routes posted throughout the facility", "SAFE", True, "Map missing in a hallway or room.", "Map is posted in every required spot.", "Photo of where one is missing. Task to Safety and compliance.")
add("P18", "EXIT signs at all exit doors", "MAINT", True, "Sign missing, dark or fallen.", "Walk to every exit door and look up.", "Photo of the door. Repair task to Maintenance.")
add("P19", "Door chimes working properly at all exits", "MAINT", True, "No sound when the door opens.", "Open each exit door and listen. Battery or plug first; test at each door.", "Battery: Shopping. Anything else: repair task to Maintenance.")
add("P20", "Sign-in sheet with temperature logs (make sure thermometer is working)", "SAFE", False, "Blank days, or the thermometer is broken.", "Log is filled in each day; thermometer reads. If the thermometer is blank or wrong: battery, placement.", "Photo of the log. Task to Safety and compliance. Broken thermometer goes to the shopping list.", find=True)
add("P21", "Hot water temperature between 105-120 degrees", "MAINT", True, "Water feels too hot or too cold.", "Run the tap and read it with a thermometer.", "Photo of the thermometer display. Above 120: urgent. Below 105: Maintenance task, not urgent. 105 to 120: Met.")
add("P22", "Fridge temperature 40 degrees (or below) and freezer 0 degrees", "MAINT", True, "Warm milk, soft or melting frozen food, wrong reading.", "Read the fridge and freezer thermometers. The fridge passes at 40 degrees F or lower; the freezer passes at 0 degrees F.", "Photo of each thermometer display. Repair task to Maintenance. Urgent if food is spoiling.", find=True)
add("P23", "Fridge / freezer: contaminated or spoiled food thrown out, all open items dated and rotated", "CLEAN", False, "Old leftovers, undated items, smell.", "Open the fridge and freezer. Look for dates.", "Photo of the shelf. Cleaning task.")
add("P24", "If there is any alcohol in the facility, is it being stored / locked away appropriately?", "SAFE", True, "Alcohol out in the open or unlocked.", "Find any alcohol; check it is locked away.", "Photo of where it is kept. Task to Safety and compliance.")
add("P25", "Ensure at least 2 days of perishable food and at least 7 days of non-perishable food", "SHOP", False, "Bare shelves or short on staples.", "Count days of food on hand.", "Photo of the pantry and fridge. Items go to the shopping list.")
add("P26", "Make sure dishes, glasses and utensils are clean and in good repair. Throw away items that are chipped or cracked.", "CLEAN", False, "Chipped dishes, cracked glasses, dirty items.", "Look through the cupboards.", "Photo. Cleaning task; replacements to the shopping list.")
add("P27", "All sharps and toxins are locked up", "SAFE", True, "Knives, razors, cleaners or chemicals within reach.", "Check every cabinet, drawer and closet.", "Photo of the unlocked spot. Task to Safety and compliance.")
add("P28", "Hygiene and grooming items (shampoo, body wash, toothbrush, toothpaste, lotions, razors, shaving cream, etc.) for residents are locked up", "SAFE", True, "Items left out in bathrooms.", "Check the bathrooms and storage.", "Photo. Task to Safety and compliance. Urgent if razors or toxins.")
add("P29", "Fire extinguisher is charged / updated and accessible (if store-bought, make sure receipt is within 1 year)", "SAFE", True, "Gauge in the red, tag out of date, blocked, no receipt.", "Look at the gauge and tag; find the receipt.", "Photo of the tag and gauge. Task to Safety and compliance.")
add("P30", "First aid kit has sterile dressing, bandages, thermometer, scissors, tweezers and first aid manual", "SHOP", False, "Kit missing or short on items.", "Open the kit and count items.", "Photo of the open kit. Missing items go to the shopping list.", find=True)
add("P31", "Make sure there are functioning flashlights available", "SHOP", False, "Dead batteries or no flashlight.", "Switch each flashlight on. Batteries in the right way; bulb.", "Photo. Batteries or flashlight to the shopping list.", find=True)
add("P32", "Make sure there is a designated activity area with supplies", "SHOP", False, "No area set up or bare supplies.", "Find the area and check supplies.", "Photo. Supplies to the shopping list.")
add("P33", "Smoke detectors are functioning properly (check)", "MAINT", True, "Chirping, no light, missing cover.", "Press the test button on each detector. A chirp usually means a weak battery.", "Photo of the detector. New battery: Shopping. Still dead: repair task to Maintenance. Ask Unsafe right now? in both cases.")
add("P34", "All furniture and fixtures are in good repair (check all common areas including living room, kitchen, dining room, bedrooms, outdoor furniture, bathroom)", "MAINT", True, "Wobbly chairs, broken fixtures, loose handles.", "Walk every area and try the furniture.", "Photo of each problem. Repair task to Maintenance. Urgent if it could hurt someone.")
add("P35", "Bedrooms have one chair, nightstand and adequate lighting for each resident, and 8 cubic feet of drawer space for each resident (closets do not count)", "SHOP", False, "Missing chair, nightstand, light or drawers.", "Check each bedroom against the list. Drawer space means the inside of the drawers added together: it must equal a box 2 ft by 2 ft by 2 ft. Measure the inside of one drawer (width, depth, height). Example: drawers 2 ft 4 in wide, 1 ft 5 in deep and 6 in tall: five of them pass, four do not. Closets do not count.", "Photo. Missing chair, nightstand, light or drawers go to the shopping list. A wobbly or broken one is P34 (Maintenance).")
add("P36", "Do a visual and physical check of all resident beds and furniture for pests. If there are any issues or concerns, immediately consult the management team for a follow-up plan.", "CLEAN", True, "Bugs, droppings or bites.", "Look and feel along seams and mattresses.", "Photo of the evidence (no resident). Tell management right away.")
add("P37", "Sufficient supply of wash cloths, towels, linen, pillow cases, blankets, etc.", "SHOP", False, "Not enough clean sets.", "Count linen against residents. Look in the laundry, linen closet and other bedrooms first.", "Photo of the linen closet. Items go to the shopping list.", find=True)
add("P38", "Make sure there is a rubber mat in all showers / tubs", "SHOP", True, "No mat, or a worn one.", "Check every shower and tub.", "Photo. Mat goes to the shopping list. Urgent if slippery.")

add("P40", "Are heat, air conditioning, plumbing, electrical, water and gas all working?", "MAINT", True, "No heat or cooling, a leak, no hot or cold water, a power problem, a gas smell.", "Check the thermostat, run a sink and flush a toilet, flip a light switch in each room. If you smell gas, leave the building and call 911.", "Photo of the problem. Repair task to Maintenance. Urgent if there is no heat, no water or a gas smell.")

# ---- B. Forms (5; F03 medication record removed, it lives in the MAR check) ----
add("F01", "Resident file (one line per resident; name box). Forms in binder: LIC 604A, LIC 601, LIC 602, LIC 603A, LIC 625, LIC 605A, LIC 627C, LIC 613C, LIC 621, LIC 9158, LIC 406, PUB 325", "FILES", False, "A form missing from the binder.", "Cross off each form that is in the binder; circle any that is missing. Write which forms need to be updated in the notes box.", "Photo of the binder tab. Task to Resident and employee files.", per=True)
add("F02", "Employee file (one line per employee: the staff on duty that day plus 2 random others). Items: ID/Passport, LIC 501, CPR, LIC 503 Health Screening Report / Physical Clearance, TB result, LIC 9163 / CCLD Clearance Letter, LIC 9182, LIC 508, SOC 341A, LIC 9052, 40 Hour Training, W-4, LIC 308 (designated responsible person)", "FILES", False, "A card or form missing, or past its date.", "Cross off each item present; circle what is missing. Write which forms need to be updated in the notes box. Use the employee's first name.", "Photo of the file's front sheet. Task to Resident and employee files.", per=True)
add("F04", "Are there any Unusual Incident Report / Death Report that need to be filled out? Fill out and place in the INCIDENT REPORT binder.", "SAFE", False, "An event with no report.", "Ask the staff and look in the binder.", "Task to Safety and compliance.")
add("F05", "Timecards completed live and filled out completely with breaks and correct dates", "TRAIN", False, "Blank rows, missing breaks, wrong dates.", "Look at this week's timecards.", "Coaching task to Training and coaching.")
add("F06", "Daily progress notes / updates on each resident documented in notebook (document behavior changes, increased symptoms, other abnormal behaviors, etc.)", "CARE", False, "Days with no notes.", "Open the notebook for this week.", "Coaching task to Training and coaching.")

# ---- C. Resident Care (14) ----
add("C01", "All resident birthdays are posted on calendar", "CARE", False, "Calendar missing birthdays.", "Compare the calendar with the birthday list.", "Task to Resident care and experience.")
add("C02", "All appointments are posted on calendar and transportation is arranged / coordinated as needed", "CARE", False, "Appointment with no ride planned.", "Look at this week's calendar.", "Task to Resident care and experience.")
add("C03", "Resident showers scheduled, completed and updated as needed", "CARE", False, "Shower sheet blank.", "Check the shower sheet.", "Task to Resident care and experience.")
add("C04", "Residents are dressed appropriately for the day; hair combed, teeth brushed, dentures cleaned, hearing aids, nails, etc.", "CARE", False, "Wrinkled or soiled clothes, uncombed hair.", "Look in person.", "Photo of the room or supplies only (never the resident). Task to Resident care and experience.")
add("C05", "Are all residents dry and free of odor?", "CARE", True, "Wet clothes or bedding, smell.", "Check in person.", "Photo of supplies (briefs, linen) only. Task to Resident care and experience.")
add("C06", "Are there any residents who need to be turned or rotated? Is staff following a schedule?", "CARE", True, "No turning chart or missed turns.", "Ask staff and check the chart.", "Task to Resident care and experience.")
add("C07", "Rooms are cleaned: beds made, empty trash, decluttered, no smell, ready for a visit", "CLEAN", False, "Dirty room, trash full, odor.", "Look at each bedroom.", "Photo of the room. Cleaning task.")
add("C08", "Are there activities throughout the day for residents?", "CARE", False, "TV only, no activity.", "Ask staff and look at the activity log.", "Task to Resident care and experience.")
add("C09", "Do residents enjoy meals?", "CARE", False, "Untouched plates, complaints.", "Ask residents and look at meal leftovers.", "Task to Resident care and experience.")
add("C10", "Are we following dietary needs (diabetic, low sodium, soft mechanical, fluid restrictions, etc.)?", "CARE", True, "The wrong food for a resident's diet.", "Compare the menu to each resident's diet.", "Task to Resident care and experience.")
add("C11", "Are we getting family members involved?", "CARE", False, "No family contact on record.", "Ask staff.", "Task to Resident care and experience.")
add("C12", "Are we providing family and / or responsible parties with updates?", "CARE", False, "No recent update logged.", "Ask staff.", "Task to Resident care and experience.")
add("C13", "Is the staff engaging / interacting with the residents daily?", "TRAIN", False, "Staff on phones, residents ignored.", "Watch for a few minutes.", "Coaching task to Training and coaching.")
add("C14", "Are residents staying hydrated throughout the day with refreshments? Are snacks available?", "CARE", False, "No drinks out, empty snack shelf.", "Look at what is out and what is stocked.", "Photo of the snack shelf. Task to Resident care and experience; supplies to the shopping list.")

# ---- D. Resident check (6) + G2 resident belongings (1) ----
add("R01", "Grooming: hair combed, teeth brushed, nails clean", "CARE", False, "Uncombed, unwashed.", "Look in person.", "Task to Resident care and experience.", per=True)
add("R02", "Clean clothes", "CARE", False, "Stained or soiled clothes.", "Look in person.", "Photo of the laundry area or clothing supplies. Task to Resident care and experience.", per=True)
add("R03", "Dry and odor-free", "CARE", True, "Wet clothes or bedding, smell.", "Check in person.", "Photo of supplies only. Task to Resident care and experience.", per=True)
add("R04", "Looks well", "CARE", True, "Looks unwell, tired, in pain or confused.", "Talk with the resident and staff.", "Task to Resident care and experience. Tell the director if worried.", per=True)
add("R05", "Caregiver is respectful", "TRAIN", False, "Rude tone, ignoring the resident.", "Watch an interaction.", "Coaching task to Training and coaching.")
add("R06", "Unexplained injury or signs of neglect", "CARE", True, "A bruise or wound nobody can explain; no care for a day or more.", "Ask staff; look at care notes.", "Always an urgent alert to the home director and team leads, for review. If leadership decides a report is needed, they create the incident report by hand (the one-click report comes after Dec 11).", per=True, force=True)
add("R07", "Resident belongings reported missing", "CARE", True, "A resident's belonging is reported missing.", "Ask staff and the resident or family which item and when.", "Urgent alert to the home director and team leads, not shopping. Leadership decides whether to create an incident report by hand (the one-click report comes after Dec 11). No resident details go into any overseer email.", force=True)


# ---- Title 22 citation / house-standard tag, appended to each item's check text (checked against search summaries only, see the review list) ----
V = lambda t: "Rule: " + t + "."
CITE = {
 "P01": "Rule: Title 22, license posting (section to be confirmed).",
 "P02": "Rule: Title 22, hospice waiver (section to be confirmed).",
 "P03": "Rule: Title 22, administrator certificate (sections 87405 and 87406; posting rule to be confirmed).",
 "P04": V("22 CCR 87468(c)"),
 "P05": "Rule: Title 22, LIC 500 personnel report (section to be confirmed).",
 "P06": "Rule: California labor law, not Title 22 (section to be confirmed).",
 "P07": "Rule: Health and Safety Code, resident councils; not Title 22 (section to be confirmed).",
 "P08": "Rule: Health and Safety Code 1569.153, theft and loss; not Title 22.",
 "P09": V("22 CCR 87468(a)(4) and (c)"),
 "P10": V("22 CCR 87468(a)(4) and (c)"),
 "P11": V("22 CCR 87212"),
 "P12": "Rule: Title 22, sample menu (section 87555 covers food service; posting rule to be confirmed).",
 "P13": V("22 CCR 87219(d)"),
 "P14": V("22 CCR 87311"),
 "P17": V("22 CCR 87212(c)"),
 "P18": "Rule: Title 22, exit signs (section to be confirmed).",
 "P19": "Rule: Title 22, exit door alarms (section to be confirmed).",
 "P20": "House standard.",
 "P21": V("22 CCR 87303(e)(2)"),
 "P22": V("22 CCR 87555(b)(21)"),
 "P23": "Rule: 22 CCR 87555(b)(28) for contaminated food. Dating and rotating open items is a house standard.",
 "P24": "Rule: 22 CCR 87309 (reasonable steps for alcohol). Locking it up is a house standard.",
 "P25": V("22 CCR 87555(b)(26)"),
 "P26": V("22 CCR 87555(b)(29)"),
 "P27": V("22 CCR 87309(a)"),
 "P28": "Rule: 22 CCR 87309(a) for razors and other sharps. Locking up the rest is a house standard.",
 "P29": "Rule: Title 22, fire extinguisher (section 87203 per the state guide; to be confirmed).",
 "P30": "Rule: Title 22, first aid kit (section to be confirmed).",
 "P31": V("22 CCR 87303(h)"),
 "P32": "Rule: 22 CCR 87219 (subsection to be confirmed).",
 "P33": "Rule: Title 22, smoke detectors (section 87203 per the state guide; to be confirmed).",
 "P34": V("22 CCR 87303(a)"),
 "P35": V("22 CCR 87307(a)(3)(B) and (E)"),
 "P36": "House standard.",
 "P37": V("22 CCR 87307(a)(3)(C)"),
 "P38": "Rule: 22 CCR 87303 (subsection to be confirmed).",
 "P40": "Rule: 22 CCR 87303(b) for temperature and 87303(e) for water and plumbing. Heat, electrical and gas: section to be confirmed.",
 "F01": V("22 CCR 87506"),
 "F02": V("22 CCR 87412"),
 "F04": V("22 CCR 87211"),
 "F05": "House standard.",
 "F06": "House standard.",
 "C01": "House standard.",
 "C02": V("22 CCR 87465"),
 "C03": V("22 CCR 87464"),
 "C04": V("22 CCR 87464"),
 "C05": "Rule: Title 22, incontinence care (section to be confirmed).",
 "C06": V("22 CCR 87606"),
 "C07": V("22 CCR 87303(a)"),
 "C08": V("22 CCR 87219"),
 "C09": "House standard.",
 "C10": V("22 CCR 87555 (diets prescribed by a doctor)"),
 "C11": "House standard.",
 "C12": V("22 CCR 87466"),
 "C13": "House standard.",
 "C14": "Rule: 22 CCR 87555 for snacks. Hydration checks are a house standard.",
 "R01": V("22 CCR 87464"),
 "R02": "House standard.",
 "R03": "Rule: Title 22, incontinence care (section to be confirmed).",
 "R04": V("22 CCR 87466"),
 "R05": V("22 CCR 87468.1"),
 "R06": V("22 CCR 87468.1 and 87211"),
 "R07": V("22 CCR 87468 (personal possessions)"),
}
# ---- v3 (2026-12-03, owner decision): citations that said "section to be checked/confirmed" are BLANKED; every other citation is marked unchecked ----
BLANK = {"P01","P02","P03","P05","P06","P07","P12","P18","P19","P29","P30","P33","P38","P32","P40","C05","R03"}
UNCHECKED = " Unchecked against official text."
for _c in list(CITE):
    if _c in BLANK:
        CITE[_c] = ""
    elif CITE[_c] == "House standard.":
        pass
    else:
        CITE[_c] = CITE[_c] + UNCHECKED
assert not [c for c, v in CITE.items() if "to be confirmed" in v or "to be checked" in v]
CITE_STATUS = {c: ("blank" if v == "" else "house standard" if v == "House standard." else "unchecked") for c, v in CITE.items()}

# ---- bucket: health_safety | licensing_compliance | other ----
# Troy's rule: Health and safety = a serious deficiency in 22 CCR 87758 or something he named urgent (the urgent flag). Licensing and compliance = other Title 22 / licensing items. Other = house standards.
HS_87758 = {"P14", "P21"}          # phone (87311) and hot water (87303(e)(2)) are named in 87758
LIC = {"P01","P02","P03","P04","P05","P07","P08","P09","P10","P11","P12","P13","P23","P25","P26","P30","P31","P32","P35","P37","F01","F02","F04","C02","C03","C04","C07","C08","C12","C14","R01","R05"}
OTH = {"P06","P20","F05","F06","C01","C09","C11","C13","R02"}

# ---- number the rows ----
rows = []
PLAIN = {}
counters = {}
for (code, label, cat, urgent, find, per, force, looks, check, then) in I:
    sec, seclabel, base = SEC[code[0]]
    n = int(code[1:])
    sort = base + n * 10
    if code in HS_87758 or urgent:
        bucket = "health_safety"
    elif code in LIC:
        bucket = "licensing_compliance"
    elif code in OTH:
        bucket = "other"
    else:
        raise SystemExit("no bucket for " + code)
    assert code in CITE, "no citation for " + code
    tail = " Use the employee's first name."
    cite = (" " + CITE[code]) if CITE[code] else ""
    plain_check = check
    if code == "F02" and check.endswith(tail):
        check = check[:-len(tail)].rstrip() + cite + tail
    else:
        check = check.rstrip() + cite
    PLAIN[code] = plain_check
    rows.append((code, sec, seclabel, sort, label, CAT[cat], urgent, find, per, force, looks, check, then, bucket))
codes = [r[0] for r in rows]
assert len(codes) == len(set(codes)), "duplicate code"
assert set(CITE) == set(codes), (set(CITE) ^ set(codes))

def q(s):
    return "'" + s.replace("'", "''") + "'"
def b(v):
    return "true" if v else "false"

SC = [
 # code, scorecard, sort, label, kind, starts_na
 ("RES-1", "resident", 10, "Are residents' daily chores, personal care and activity needs completed? Review daily care notes and check resident rooms.", "rated", False),
 ("RES-2", "resident", 20, "Are residents appropriately groomed and dressed? Clean clothes, hair taken care of, etc.", "rated", False),
 ("RES-3", "resident", 30, "Are residents participating in daily social and physical activities?", "rated", False),
 ("RES-4", "resident", 40, "Are residents receiving daily meals and snacks? (meals 3 times a day, 3 snacks a day)", "rated", False),
 ("RES-5", "resident", 50, "Do any residents have behavioral changes or concerns needing attention?", "rated", False),
 ("RES-6", "resident", 60, "How do residents get along with staff and the administrator?", "rated", False),
 ("RES-7", "resident", 70, "Rate clients' overall health (1-10, 10 = best).", "rating_only", False),
 ("FAC-1", "facility", 10, "Front and back yard landscape looks presentable for visitors; grass watered consistently.", "rated", False),
 ("FAC-2", "facility", 20, "Essential visitors and residents are properly signing in and out, completed properly with dates and signatures.", "rated", False),
 ("FAC-3", "facility", 30, "Common areas are clean, decluttered, odor-free, dusted, organized and plants watered: kitchen/dining, living, bathrooms, bedrooms, laundry, garage.", "rated", False),
 ("FAC-4", "facility", 40, "Medications, toxins, detergents, hygiene supplies, sharps and other hazardous items are properly locked. Check drawers, closets and cabinets. Make sure that sharps and cleaning supplies are not locked in the same place.", "rated", False),
 ("FAC-5", "facility", 50, "Floors are not sticky or dirty; grout is detailed and clean.", "rated", False),
 ("FAC-6", "facility", 60, "Rate overall health of facility (1-10, 10 = best).", "rating_only", False),
 ("STF-1", "staff", 10, "Staff know how to professionally greet visitors at the door.", "rated", False),
 ("STF-2", "staff", 20, "Staff follow dress code and look professional; closed-toe shoes.", "rated", False),
 ("STF-3", "staff", 30, "Staff sign timesheets LIVE; timesheets are correct, legible and printed for payroll.", "rated", True),
 ("STF-4", "staff", 40, "Staff complete tasks on task sheets, sign MARs, store medications properly and communicate with management.", "rated", False),
 ("STF-5", "staff", 50, "Staff can cook a balanced, delicious and presentable meal.", "rated", False),
 ("STF-6", "staff", 60, "Staff implement daily exercise and activities and build relationships with clients.", "rated", False),
 ("STF-7", "staff", 70, "Staff communicate with administrator, family members and others professionally (verbal and written).", "rated", False),
 ("STF-8", "staff", 80, "Rate staff overall health (1-10, 10 = best).", "rating_only", False),
]
MAP = {
 "RES-1": ["F06", "C03", "C07"], "RES-2": ["C04", "R01", "R02"], "RES-3": ["C08"], "RES-4": ["C09", "C14"],
 "RES-5": ["F06", "R04"], "RES-6": ["C13", "R05"], "RES-7": [],   # edit (a): no overlaps
 "FAC-1": [],  # source is a room-sheet line (Front and Back Yard); no walkthrough item exists for it yet
 "FAC-2": ["P20"], "FAC-3": ["C07", "P34", "P36"], "FAC-4": ["P27", "P28"], "FAC-5": ["C07"], "FAC-6": [],
 "STF-1": [], "STF-2": [], "STF-3": ["F05"], "STF-4": [], "STF-5": ["C09"], "STF-6": ["C08", "C13"], "STF-7": ["C12"], "STF-8": [],
}
for k, v in MAP.items():
    for c in v:
        assert c in codes, (k, c)
assert set(MAP) == {s[0] for s in SC}

with open(os.path.join(OUT, "S2a_walkthrough_items_seed_DRAFT_v3.sql"), "w") as f:
    f.write("-- DRAFT v3 (2026-12-03). NOT RUN. NOT FOR MERGE until the owner has reviewed it and a rolled-back dry run has passed.\n")
    f.write("-- Data only. Needs the S2 column migration first (adds walkthrough_item.force_urgent AND walkthrough_item.bucket).\n")
    f.write("-- v3: same 63 rows, counts and flags as v2. Changes: every citation that said \"section to be checked / confirmed\" is blanked (P01, P02, P03, P05, P06, P07, P12, P18, P19, P29, P30, P33, P38, P32, P40, C05, R03: 17 items, P06 added by the owner on 2026-12-03); every other citation ends \"Unchecked against official text.\"; F01 label no longer says \"up to 6\".\n")
    f.write("-- v2: 63 rows. Removed F03 (medication record), P15 (PPE / COVID supplies), P16 (new PINs from CCLD). Added P40 (heat, air, plumbing, electrical, water, gas). Medication checks live only in the MAR check.\n")
    f.write("-- bucket: health_safety = a serious deficiency in 22 CCR 87758 or something the owner named urgent; licensing_compliance = other Title 22 / licensing items; other = house standards.\n")
    f.write("-- check_text ends with a citation marked \"Unchecked against official text.\", or says House standard., or carries no citation at all (blank, owner decision 2026-12-03).\n")
    f.write("-- Source: owner-approved first version of the walkthrough item list. Every value below is editable text, not code.\n")
    f.write("-- per_resident (asked once per person, label holds the name, 60 characters max): true for F01, R01-R04, R06 (once per resident) and F02 (once per employee), owner decision 2026-12-02. R05 is once per home. R07 is an item as well as a room-sheet line type.\n")
    f.write("-- find_it_first only changes anything for category 'shopping' (walkthrough_submit tests r.find_it_first and r.category = 'shopping');\n")
    f.write("--   P20 (safety) and P22 (maintenance) carry find_it_first = true as the list says, but it has no effect on them.\n")
    f.write("-- Every item: photo_requirement = 'optional', active = true. Re-running is safe: on conflict (code) do nothing.\n\n")
    f.write("insert into public.walkthrough_item\n  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text)\nvalues\n")
    out = []
    for r in rows:
        code, sec, seclabel, sort, label, cat, urg, find, per, force, looks, check, then, bucket = r
        out.append("  (%s, %s, %s, %d, %s, %s, %s, 'optional', %s, %s, %s, %s, %s, %s, %s)" % (
            q(code), q(sec), q(seclabel), sort, q(label), q(cat), b(urg), b(find), b(per), b(force), q(bucket), q(looks), q(check), q(then)))
    f.write(",\n".join(out))
    f.write("\non conflict (code) do nothing;\n")

with open(os.path.join(OUT, "S2b_scorecard_items_seed_DRAFT_v3.sql"), "w") as f:
    f.write("-- DRAFT v3 (2026-12-03). NOT RUN. NOT FOR MERGE until reviewed and dry-run. Same 21 items and 25 source rows as v2.\n")
    f.write("-- Needs the S3a tables: scorecard_item, scorecard_item_source.\n")
    f.write("-- 21 items approved: Resident 7 + Facility 6 + Staff 8. The notes box is NOT a row here; it is the notes column on each scorecard.\n")
    f.write("-- Edit (a): RES-7 has no walkthrough overlaps (rating only). Edit (b): STF-3 starts_na = true (per-item setting the overseer can change).\n")
    f.write("-- FAC-1 has no row in scorecard_item_source here: its source is P39 (S2c, optional). v2: the F03 links are gone from FAC-4 and STF-4; STF-4 now has no walkthrough source.\n\n")
    f.write("insert into public.scorecard_item (code, scorecard, sort, label, kind, starts_na)\nvalues\n")
    f.write(",\n".join("  (%s, %s, %d, %s, %s, %s)" % (q(c), q(s), n, q(l), q(k), b(na)) for (c, s, n, l, k, na) in SC))
    f.write("\non conflict (code) do nothing;\n\n")
    f.write("insert into public.scorecard_item_source (scorecard_item_code, walkthrough_item_code)\nvalues\n")
    pairs = [(k, c) for k, v in MAP.items() for c in v]
    f.write(",\n".join("  (%s, %s)" % (q(a), q(c)) for a, c in pairs))
    f.write("\non conflict do nothing;\n")

# ---- S2c: OPTIONAL yard item (Troy accepts or rejects; separate file, separate lines) ----
with open(os.path.join(OUT, "S2c_optional_yard_item_DRAFT_v3.sql"), "w") as f:
    f.write("-- DRAFT v3 (2026-12-03, unchanged from v2 apart from this line). NOT RUN. OPTIONAL: the owner accepts or rejects this whole file. If rejected, FAC-1 stays without a walkthrough source until the room sheet exists.\n")
    f.write("-- Label wording is the owner's (2026-12-02): Has the landscaper been onsite within the last week? The one-sentence hint, the P39 code and the sort number are mine (INFERRED).\n")
    f.write("-- looks_like and then_text are left empty on purpose (one plain sentence only). The task still goes to Maintenance because the category is maintenance.\n")
    f.write("-- Part 1 goes with the S2 walkthrough seed. Part 2 goes with the S2 scorecard seed.\n\n")
    f.write("-- PART 1: the item\n")
    f.write("insert into public.walkthrough_item\n  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text)\nvalues\n")
    f.write("  ('P39', 'physical_plant', 'Physical Plant', 390, %s, 'maintenance', false, 'optional', false, false, false, 'other', null, %s, null)\non conflict (code) do nothing;\n\n" % (
        q("Has the landscaper been onsite within the last week?"),
        q("Ask staff or check the landscaper's visit record. House standard.")))
    f.write("-- PART 2: the scorecard link (needs the S3a tables)\n")
    f.write("insert into public.scorecard_item_source (scorecard_item_code, walkthrough_item_code) values ('FAC-1', 'P39') on conflict do nothing;\n")

# ---- report counts ----
from collections import Counter
print("walkthrough items:", len(rows))
print("by section:", dict(Counter(r[1] for r in rows)))
print("by category:", dict(Counter(r[5] for r in rows)))
print("ask_urgent:", sum(1 for r in rows if r[6]), "| force_urgent:", [r[0] for r in rows if r[9]])
print("find_it_first:", [r[0] for r in rows if r[7]])
print("per_resident:", [r[0] for r in rows if r[8]])
print("find_it_first but not shopping (no effect):", [r[0] for r in rows if r[7] and r[5] != "shopping"])
print("scorecard items:", len(SC), "| rating_only:", [s[0] for s in SC if s[4] == "rating_only"], "| notes:", [s[0] for s in SC if s[4] == "notes"], "| starts_na:", [s[0] for s in SC if s[5]])
print("by bucket:", dict(Counter(r[13] for r in rows)))
print("mapping rows:", sum(len(v) for v in MAP.values()))
print("scorecard items with a source:", sum(1 for v in MAP.values() if v), "| without:", [k for k, v in MAP.items() if not v])
used = Counter(c for v in MAP.values() for c in v)
print("walkthrough items feeding >1 scorecard item:", {c: n for c, n in used.items() if n > 1})

# ---- v3: owner review list (markdown, no SQL), built from the same rows so it cannot drift from the seed ----
NOTES = {
 "P01": "Citation blanked. Is license posting 87113 or 87115? Not checked.",
 "P02": "Citation blanked. Is the hospice waiver 87632 or 87716? Not checked.",
 "P03": "Citation blanked. 87405 and 87406 cover the certificate; I did not find the posting rule.",
 "P05": "Citation blanked. LIC 500 section not found.",
 "P06": "Citation blanked (your decision 2026-12-03). It is a labor-law poster, not Title 22, so the bucket is Other under your rule; move it to Licensing and compliance if you prefer.",
 "P07": "Citation blanked. Resident council rights are in the Health and Safety Code; section not found.",
 "P12": "Citation blanked. 87555 is food service; the posting rule was not found.",
 "P14": "Health and safety because the phone is named in 87758 (the part of the list I could see).",
 "P18": "Citation blanked.", "P19": "Citation blanked.",
 "P21": "Health and safety because hot water is in 87758. Pass line 105 to 120 is from your list.",
 "P22": "The 40 F fridge and 0 F freezer pass lines are yours; the rule number comes from a summary.",
 "P23": "May belong in Health and safety: 87758 item 10 (food storage) was not visible to me. Dating and rotating is a house standard.",
 "P24": "Your urgent 'locked away' is stricter than 87309, which says 'reasonable steps'. Locking is a house standard.",
 "P25": "May belong in Health and safety once the full 87758 list is read (food storage).",
 "P26": "May belong in Health and safety once the full 87758 list is read.",
 "P28": "'Locked' is a house standard for everything except razors and other sharps.",
 "P29": "Citation blanked. A summary pointed to 87203; not checked.",
 "P30": "Citation blanked.", "P32": "Citation blanked (subsection not found).",
 "P33": "Citation blanked. A summary pointed to 87203; not checked.",
 "P35": "Closets and the 8 cubic feet come from a summary of 87307(a)(3)(E), not the official text. The drawer sizes in the example are my numbers, chosen to match your 8.3 figure.",
 "P38": "Citation blanked.",
 "P40": "The wording, the urgent flag, the Health and safety bucket and the 'smell gas, call 911' line are mine, not yours. Citation blanked.",
 "F01": "Label no longer says 'up to 6' (your decision). The form shows one row per person only after the per-person rows work lands.",
 "F02": "Staff on duty plus 2 random others; LIC 308 added; use the first name.",
 "C05": "Citation blanked. Incontinence-care section not found.",
 "C06": "Health and safety because it is urgent; rule number is from a summary.",
 "R03": "Citation blanked. Incontinence-care section not found. Health and safety because it is urgent.",
 "R06": "Always urgent. Leadership decides about an incident report; the one-click report comes after Dec 11.",
 "R07": "Always urgent. Leadership decides about an incident report; names never go in emails.",
}
BKT = {"health_safety": "Health and safety", "licensing_compliance": "Licensing and compliance", "other": "Other"}
def cite_cell(code):
    st = CITE_STATUS[code]
    if st == "blank": return "blank"
    if st == "house standard": return "house standard"
    t = CITE[code].replace(UNCHECKED, "").replace("Rule: ", "").rstrip(".")
    return "unchecked: " + t
md = []
secs = [("physical_plant", "A. Physical Plant"), ("forms", "B. Forms"), ("resident_care", "C. Resident Care"), ("resident_check", "D. Resident Check")]
for sec, title in secs:
    md.append("\n### %s\n" % title)
    md.append("| Code | Question as shown | Bucket | Urgent | Hint (what to check) | Citation | Needs a human check |")
    md.append("|---|---|---|---|---|---|---|")
    for r in rows:
        code, s_, sl, sort, label, cat, urg, find, per, force, looks, check, then, bucket = r
        if s_ != sec: continue
        u = "Always" if force else ("Yes" if urg else "No")
        md.append("| %s | %s | %s | %s | %s | %s | %s |" % (code, label, BKT[bucket], u, PLAIN[code], cite_cell(code), NOTES.get(code, "-")))
    if sec == "physical_plant":
        md.append("| P39 (optional, S2c) | Has the landscaper been onsite within the last week? | Other | No | Ask staff or check the landscaper's visit record. | house standard | Label is yours; the hint, the code and the sort number are mine. Separate file; you accept or reject it. |")
with open(os.path.join(OUT, "S2_hints_review_list_v3.md"), "w") as f:
    f.write("\n".join(md) + "\n")
print("review rows:", sum(1 for l in md if l.startswith("| ") and not l.startswith("| Code")), "| citation status:", dict(Counter(CITE_STATUS.values())))

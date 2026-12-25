"""Exercise status filters, evidence, UTC periods and schedule forms without making writes."""
import time


def replay(command, snapshot, wait_ready, click_button):
    def check(step, expected, missing=""):
        time.sleep(.35)
        command("settle")
        route, labels = snapshot("org-tool-compliance-" + step)
        assert route == "/compliance", route
        assert any(expected in label for label in labels), (step, labels[-75:])
        assert not missing or all(missing not in label for label in labels), step

    def act(action):
        command(action)
        command("settle")

    def click(x, y):
        act(f"click,{x},{y}")

    check("list", "Review access changes")
    click(377, 338)
    check("gaps", "Evaluate controls", "Review access changes")
    click(303, 338)
    check("evidence", "Review access changes", "Evaluate controls")
    click(466, 338)
    check("excluded", "Registration and removal", "Review access changes")
    click(568, 338)
    check("unowned", "Evaluate controls", "Review access changes")
    click(568, 338)
    click(307, 470)
    check("detail", "Unresolved findings.")
    click(307, 470)
    click(307, 545)
    check("assigned", "Last changed")
    act("scroll,-2000,600")
    check("bottom", "Pack schedules")
    click_button("New schedule", 1182, 687)
    wait_ready("field:schedule-day", 5)
    check("schedule", "Email recipients")
    act("select,schedule-cadence,monthly")
    act("select,schedule-day,31")
    act("input,schedule-emails,example@example.org")
    check("monthly", "Enabled")
    click_button("Cancel", 732, 648)
    command("settle")
    click_button("Edit", 1186, 735)
    wait_ready("field:schedule-day", 5)
    check("edit-schedule", "Edit evidence pack schedule")
    click_button("Cancel", 732, 648)
    command("settle")
    act("scroll,2000,600")
    click(307, 545)
    act("select,compliance-period,previous-quarter")
    check("quarter", "(UTC)")
    act("select,compliance-period,custom")
    check("custom", "From")
    act("input,compliance-from,9999-12-31")
    check("invalid", "Pick a start date")

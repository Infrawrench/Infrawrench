"""Exercise invoice forms and delivery states without sending or saving anything."""
import time


def replay(command, snapshot, wait_ready):
    def click(x, y):
        command(f"click,{x},{y}")
        command("settle")

    def check(step, expected):
        for _ in range(3):
            time.sleep(.12)
            command("settle")
        route, labels = snapshot("org-tool-invoices-" + step)
        assert route.startswith("/invoices"), route
        assert any(expected in label for label in labels), (step, labels[-15:])

    def dialog(x, y, step, text):
        click(x, y)
        wait_ready("InvoiceDialog::draft", 6)
        check(step, text)

    def bottom(step, text):
        command("scroll,-4000,565")
        check(step, text)

    def back():
        click(330, 109)

    def outside():
        click(1080, 144)

    dialog(1188, 250, "customer", "Billing address")
    bottom("pricing", "Save the customer")
    outside()
    dialog(1133, 311, "edit", "Contact name")
    bottom("customer-end", "Preview against that month")
    outside()
    dialog(1040, 311, "raise", "Raise draft")
    outside()
    dialog(1040, 250, "assign", "Spend that moves")
    outside()
    click(508, 111)
    check("profiles", "New profile")
    dialog(1207, 182, "profile", "Profile name")
    bottom("profile-end", "Upload logo")
    outside()
    dialog(1129, 259, "profile-edit", "Profile name")
    outside()
    click(653, 111)
    wait_ready("UnassignedSpend::data", 6)
    check("spend", "COST CENTRE OR ACCOUNT")
    command("check,spend-select-0")
    check("selected", "Assign 1 selected")
    click(747, 243)
    wait_ready("AssignForm::preview", 6)
    check("preview", "Billed to now")
    outside()
    click(360, 111)
    click(760, 421)
    wait_ready("InvoiceDetail::view", 6)
    check("draft", "Delete draft")
    back()
    click(760, 462)
    check("issued", "INV-2026-0002")
    dialog(454, 296, "void", "Reason (required)")
    outside()
    back()
    click(760, 503)
    check("sent", "Send again")

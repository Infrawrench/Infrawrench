"""Exercise the toolbar and keyboard paths with an isolated synthetic account."""


def replay(command, snapshot, wait_ready, click_button=None):
    def act(action):
        command(action)
        command("settle")

    def press(label, x, y):
        if click_button:
            click_button(label, x, y)
        else:
            command(f"click,{x},{y}")
        command("settle")

    def check(step, label):
        command("hover,1,1")
        route, labels = snapshot("org-tool-account-" + step)
        assert route == "/accounts/example", route
        assert any(label in text for text in labels), (step, labels[-20:])
        assert all("fixture-saved" not in text for text in labels)

    check("inventory", "Create EC2 Instance")
    press("Rename", 817, 104)
    wait_ready("field:account-rename-input", 7)
    command("expect,account-rename-input,Production")
    check("rename", "Cancel")
    act("input,account-rename-input,Discard this edit")
    press("Cancel", 590, 110)
    press("Update credentials", 914, 104)
    wait_ready("field:edit-account-field-accessKeyId", 7)
    command("expect,edit-account-field-accessKeyId,fixture-access")
    command("expect,edit-account-field-secretAccessKey,")
    check("credentials", "Save credentials")
    act("key,escape")
    press("Change apps", 1024, 104)
    check("apps", "Apps for Production")
    # Restrict the draft to Costs. The checklist must update immediately.
    press("Infrastructure", 530, 182)
    press("Observability", 530, 222)
    labels = command("labels")
    assert "Cost reporting" in labels and "Resource inventory" not in labels, labels[-30:]
    act("key,escape")
    press("Check credentials", 1132, 104)
    check("check", "Check credentials: Production")
    assert "Resource inventory" in command("labels"), "Cancelled app selection persisted"
    act("key,escape")
    press("Remove", 1226, 104)
    check("remove", "Delete account")
    # A trailing character must keep the confirmation inert, even on Enter.
    act("input,confirm-delete-account-input,Production!")
    act("submit,confirm-delete-account-input")
    command("expect,confirm-delete-account-input,Production!")
    press("Cancel", 675, 474)
    press("Remove", 1226, 104)
    command("expect,confirm-delete-account-input,")
    act("key,escape")
    assert "Delete account" not in command("labels")

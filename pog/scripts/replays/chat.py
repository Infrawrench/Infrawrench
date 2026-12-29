"""Chat history, streamed Markdown and scrolling."""

import json
import time

from PIL import Image, ImageChops


def replay(scene):
    if scene.name in ("org-chat-list", "org-chat-empty"):
        if scene.name == "org-chat-list":
            scene.command("click,1081,180")
            scene.save("chat-archived")
            assert (scene.tmp / "chat-archived").read_text() == "sample-1"
            expected = "claude-opus-5-5"
            scene.choose("chat-models", "new-chat-model", expected)
            scene.click_button("New chat", 1075, 109)
            scene.save("chat-created")
        else:
            scene.command("click,217,193")
            expected = "claude-sonnet-5-5"
            scene.save("chat-default")
        assert any((scene.tmp / "fields").glob("*.png")), "Missing new conversation composer"
        assert json.loads((scene.tmp / "chat-created.json").read_text()) == {"model": expected}
        if scene.name == "org-chat-list":
            scene.command("matches,chat-model,Claude Opus 5.5")
            scene.command("select,chat-model,claude-sonnet-5-5")
            scene.save("chat-switched")
            scene.command("matches,chat-model,Claude Sonnet 5.5")
            assert json.loads((scene.tmp / "chat-model.json").read_text()) == {"model": "claude-sonnet-5-5"}
            scene.command("click,55,444")
            scene.save("chat-all")
        else:
            scene.command("click,216,220")
            scene.save("chat-closed")
            # Archiving from the sidebar removes the conversation's tab.
            # Reference leaves the URL in history with no active workspace tab.
            labels = scene.command("labels")
            assert "Drag dashboards, accounts, or resources here to pin tabs" in labels, labels[:10]
            assert all("No chats yet." not in label for label in labels)
            assert not any((scene.tmp / "fields").glob("*.png")), "Archived chat still has a composer"
            assert (scene.tmp / "chat-archived").read_text() == "created"
    if scene.name == "org-chat":
        scene.command("input,chat-message-input,send me a long poem")
        scene.command("settle")
        scene.command("submit,chat-message-input")
        scene.command("settle")
        assert scene.server.partial.wait(5)
        scene.save("chat-partial")
        assert not scene.server.complete.is_set()
        assert json.loads((scene.tmp / "message.json").read_text()) == {
            "text": "send me a long poem"
        }

        def transcript(key):
            with Image.open(scene.out / (key + ".scene.png")) as im:
                return (
                    im.convert("L")
                    .resize((1280, 820))
                    .crop((372, 122, 1147, 715))
                )

        partial = ImageChops.difference(
            transcript("org-chat"), transcript("chat-partial")
        )
        assert (
            sum(partial.crop((0, 167, 775, 266)).histogram()[20:]) > 500
        ), "Markdown missing before EOF"
        scene.server.resume.set()
        assert scene.server.rendered.wait(5)
        scene.save("chat-streamed")
        scene.server.finish.set()
        assert scene.server.complete.wait(5)
        time.sleep(0.6)
        scene.save("chat-poem")
        shift = ImageChops.difference(
            transcript("chat-streamed"), transcript("chat-poem")
        )
        assert (
            sum(shift.histogram()[20:]) < 100
        ), "Reply moved when history replaced the stream"
        with Image.open(scene.out / "chat-partial.scene.png") as a, Image.open(
            scene.out / "chat-poem.scene.png"
        ) as b:
            delta = ImageChops.difference(a, b).resize((1280, 820)).convert("L")
            assert delta.crop(
                (360, 390, 1190, 720)
            ).getbbox(), "Missing streamed text"
        scene.command("expect,chat-message-input,")
        scene.command("scroll,1800")
        scene.save("chat-top")
        with Image.open(scene.out / "chat-top.scene.png") as top, Image.open(
            scene.out / "chat-poem.scene.png"
        ) as bottom:
            delta = (
                ImageChops.difference(top, bottom)
                .resize((1280, 820))
                .convert("L")
            )
            assert delta.crop(
                (370, 125, 1150, 716)
            ).getbbox(), "Long reply did not scroll"

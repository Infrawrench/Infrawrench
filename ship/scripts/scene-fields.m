// Appended only to the isolated comparison executable. GPUI renders the
// parent scene, while the actual NSTextFields draw into separate bitmaps.
void parity_render_fields(NSView *host, const char *directory) {
    ShipFields *state = fieldsFor(host);
    NSUInteger index = 0;
    NSCAssert(state.activeControls.count == state.selects.count + state.checks.count + state.colors.count + state.sliders.count, @"Background controls remain above the front dialog");
    NSCAssert(state.activeEditors.count == state.editors.count, @"An editor survived behind a dialog");
    NSCAssert(state.visible.count == state.fields.count, @"A text field survived behind a dialog");
    NSMutableArray<NSView *> *views = [state.visible mutableCopy];
    [views addObjectsFromArray:state.editors.allValues];
    [views addObjectsFromArray:state.selects.allValues];
    [views addObjectsFromArray:state.checks.allValues];
    [views addObjectsFromArray:state.colors.allValues];
    [views addObjectsFromArray:state.sliders.allValues];
    for (NSTextField *field in state.visible) {
        if ([field isKindOfClass:ShipDateField.class]) [views addObject:((ShipDateField *)field).calendarButton];
    }
    for (NSView *field in views) {
        if (field.isHidden || NSIsEmptyRect(field.bounds)) continue;
        // Only the public account fixture may exercise the masked drawing path.
        if ([field isKindOfClass:NSSecureTextField.class]) {
            NSString *text = ((NSTextField *)field).stringValue;
            if (text.length && ![text isEqualToString:@"fixture-only"]) continue;
        }
        NSBitmapImageRep *bitmap = [field bitmapImageRepForCachingDisplayInRect:field.bounds];
        if (!bitmap) continue;
        [field cacheDisplayInRect:field.bounds toBitmapImageRep:bitmap];
        CGFloat top = host.isFlipped ? NSMinY(field.frame) : NSHeight(host.bounds) - NSMaxY(field.frame);
        CGFloat scale = host.window.backingScaleFactor;
        NSString *name = [NSString stringWithFormat:@"%lu_%ld_%ld.png",
            (unsigned long)index++, lround(NSMinX(field.frame)*scale), lround(top*scale)];
        NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        [png writeToFile:[@(directory) stringByAppendingPathComponent:name] atomically:YES];
    }
}

bool parity_matches(NSView *host, const char *ident, const char *expected) {
    ShipFields *state = fieldsFor(host);
    ShipSelect *select = state.selects[@(ident)];
    if (select && !select.hidden) return [select.selectedItem.title isEqualToString:@(expected)];
    NSScrollView *scroll = state.editors[@(ident)];
    if (scroll && !scroll.hidden) return [[(NSTextView *)scroll.documentView string] isEqualToString:@(expected)];
    NSTextField *field = state.fields[@(ident)];
    if (!field || field.hidden || [field isKindOfClass:NSSecureTextField.class]) return false;
    return [field.stringValue isEqualToString:@(expected)];
}

// Read the actual NSMenu, including option order, disabled state and selection.
// Used only by explicit synthetic popup replays, never by field inventory.
bool parity_select_menu(NSView *host, const char *ident, const char *path) {
    ShipSelect *select = fieldsFor(host).selects[@(ident)];
    if (!select.enabled || select.hidden || NSIsEmptyRect(select.bounds)) return false;
    NSMutableArray *options = [NSMutableArray array];
    for (NSMenuItem *item in select.itemArray) {
        [options addObject:@{@"value": item.representedObject ?: NSNull.null,
                             @"label": item.title, @"disabled": @((BOOL)!item.enabled)}];
    }
    NSDictionary *menu = @{@"options": options, @"value": select.selectedItem.representedObject ?: NSNull.null};
    NSData *data = [NSJSONSerialization dataWithJSONObject:menu options:0 error:nil];
    return [data writeToFile:@(path) atomically:YES];
}

bool parity_select_choice(NSView *host, const char *ident, const char *value) {
    ShipSelect *select = fieldsFor(host).selects[@(ident)];
    if (!select.enabled) return false;
    for (NSMenuItem *item in select.itemArray) {
        if (item.enabled && [item.representedObject isEqual:@(value)]) {
            [select selectItem:item];
            return [select sendAction:select.action to:select.target];
        }
    }
    return false;
}

bool parity_toggle_check(NSView *host, const char *ident) {
    ShipCheck *box = fieldsFor(host).checks[@(ident)];
    if (!box.enabled) return false;
    [box performClick:nil];
    return true;
}

// Query the real native controls without revealing the value of a field.
bool parity_visible(NSView *host, const char *ident) {
    ShipFields *state = fieldsFor(host);
    NSString *key = @(ident);
    for (NSTextField *field in state.visible) {
        if ([field.identifier isEqual:key] && !field.isHidden && !NSIsEmptyRect(field.bounds)) return true;
    }
    NSView *view = state.selects[key] ?: (NSView *)state.colors[key] ?: (NSView *)state.checks[key] ?: (NSView *)state.editors[key];
    return view && !view.isHidden && !NSIsEmptyRect(view.bounds);
}

// Exercise NSTextView tracking without moving the user's pointer or sending
// a system-wide event. AppKit reads the drag and release from this test app's
// queue while mouseDown: is on the stack. Coordinates are in window points.
static bool parity_drag_text(NSTextView *editor) {
    NSWindow *window = editor.window;
    if (!window || !editor.string.length) return false;
    NSPoint points[2];
    for (NSUInteger i = 0; i < 2; ++i) {
        NSUInteger index = i ? editor.string.length : 0;
        NSRect rect = [editor firstRectForCharacterRange:NSMakeRange(index, 0) actualRange:NULL];
        if (NSHeight(rect) <= 0) return false;
        points[i] = [window convertPointFromScreen:NSMakePoint(NSMinX(rect), NSMidY(rect))];
    }
    NSPoint begin = points[0], end = points[1];
    NSTimeInterval start = NSProcessInfo.processInfo.systemUptime;
    NSEvent *(^mouse)(NSEventType, int) = ^(NSEventType type, int step) {
        return [NSEvent mouseEventWithType:type location:(step ? end : begin)
            modifierFlags:0 timestamp:start + 0.08 * step windowNumber:window.windowNumber
            context:nil eventNumber:step + 1 clickCount:1 pressure:step == 2 ? 0.0 : 1.0];
    };
    [NSApp postEvent:mouse(NSEventTypeLeftMouseUp, 2) atStart:YES];
    [NSApp postEvent:mouse(NSEventTypeLeftMouseDragged, 1) atStart:YES];
    [editor mouseDown:mouse(NSEventTypeLeftMouseDown, 0)];
    return true;
}

// Drive the AppKit field editor. Model callbacks, selection, marked text and
// the undo stack all belong to the same editor used by a visible window.
bool parity_edit(NSView *host, const char *ident, const char *operation, const char *value) {
    NSTextField *field = fieldsFor(host).fields[@(ident)];
    if (!field.enabled || !field.editable || field.hidden ||
        [field isKindOfClass:NSSecureTextField.class]) return false;
    NSString *op = @(operation);
    if ([op isEqual:@"focus"] && ![host.window makeFirstResponder:field]) return false;
    NSTextView *editor = (NSTextView *)field.currentEditor;
    if (!editor || editor != host.window.firstResponder || editor.hasMarkedText) return false;
    if ([op isEqual:@"focus"]) return editor.insertionPointColor.alphaComponent > 0;
    if ([op isEqual:@"drag-all"]) return parity_drag_text(editor);
    if ([op isEqual:@"range"]) {
        NSRange range = editor.selectedRange;
        return [[NSString stringWithFormat:@"%lu:%lu", (unsigned long)range.location,
                    (unsigned long)range.length] isEqual:@(value)];
    }
    if ([op isEqual:@"insert"]) [editor insertText:@(value) replacementRange:editor.selectedRange];
    else if ([op isEqual:@"all"]) [editor selectAll:nil];
    else if ([op isEqual:@"left"]) [editor moveLeft:nil];
    else if ([op isEqual:@"shift-left"]) [editor moveLeftAndModifySelection:nil];
    else if ([op isEqual:@"delete"]) [editor deleteForward:nil];
    else if ([op isEqual:@"backspace"]) {
        [editor breakUndoCoalescing];
        [editor deleteBackward:nil];
    }
    else if ([op isEqual:@"undo"] || [op isEqual:@"redo"]) {
        BOOL redo = [op isEqual:@"redo"];
        NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
            modifierFlags:NSEventModifierFlagCommand | (redo ? NSEventModifierFlagShift : 0)
            timestamp:0 windowNumber:host.window.windowNumber context:nil
            characters:@"z" charactersIgnoringModifiers:@"z" isARepeat:NO keyCode:6];
        return editKey(event, field, editor) == nil;
    }
    else if ([op isEqual:@"blur"]) return [host.window makeFirstResponder:host];
    else return false;
    return true;
}

// Drive the native text delegate, then continue keyboard navigation in GPUI.
bool parity_tab_from(NSView *host, const char *identifier, bool backwards) {
    ShipFields *state = fieldsFor(host);
    NSTextView *area = (NSTextView *)state.editors[@(identifier)].documentView;
    if ([area isKindOfClass:ShipTextArea.class] && area.selectable && !area.hidden) {
        if (![host.window makeFirstResponder:area]) return false;
        return [state textView:area doCommandBySelector:backwards ? @selector(insertBacktab:) : @selector(insertTab:)];
    }
    NSTextField *field = state.fields[@(identifier)];
    if (!field || !field.enabled || field.hidden) return false;
    if (![host.window makeFirstResponder:field]) return false;
    return [state control:field textView:(NSTextView *)field.currentEditor
        doCommandBySelector:backwards ? @selector(insertBacktab:) : @selector(insertTab:)];
}

// Read only the test window. Querying its content view connects AccessKit
// for subsequent frames without activating the application or using AXUIElement.
void parity_enable_accessibility(NSView *host) {
    (void)host.window.contentView.accessibilityChildren;
}

static NSDictionary *parity_control(NSView *host, id view, BOOL nativeField) {
    NSString *role = [view accessibilityRole];
    if (!role) return nil;
    NSRect frame = [host.window convertRectFromScreen:[view accessibilityFrame]];
    frame = [host convertRect:frame fromView:nil];
    if (NSIsEmptyRect(frame) || !NSIntersectsRect(frame, host.bounds)) return nil;
    CGFloat y = host.isFlipped ? NSMinY(frame) : NSHeight(host.bounds)-NSMaxY(frame);
    NSString *label = nil;
    if (nativeField) {
        if ([view respondsToSelector:@selector(accessibilityLabel)]) label = [view accessibilityLabel];
        if (!label.length && [view respondsToSelector:@selector(accessibilityPlaceholderValue)])
            label = [view accessibilityPlaceholderValue];
    } else {
        if ([view respondsToSelector:@selector(accessibilityTitle)]) label = [view accessibilityTitle];
        if (!label.length && [view respondsToSelector:@selector(accessibilityLabel)])
            label = [view accessibilityLabel];
    }
    // Never inspect a field value or user-entered text.
    BOOL enabled = ![view respondsToSelector:@selector(isAccessibilityEnabled)] || [view isAccessibilityEnabled];
    return @{@"role":role, @"label":label ?: @"", @"disabled":@(!enabled),
        @"rect":@{@"x":@(NSMinX(frame)),@"y":@(y),@"width":@(NSWidth(frame)),@"height":@(NSHeight(frame))}};
}

static void parity_children(NSView *host, id node, NSHashTable *seen, NSMutableArray *controls) {
    if (!node || [seen containsObject:node] || ![node respondsToSelector:@selector(accessibilityChildren)]) return;
    [seen addObject:node];
    for (id child in [node accessibilityChildren]) {
        if ([seen containsObject:child] || ![child respondsToSelector:@selector(accessibilityRole)]) continue;
        NSString *role = [child accessibilityRole];
        if ([role isEqualToString:NSAccessibilityTextAreaRole] ||
            [role isEqualToString:NSAccessibilityTextFieldRole]) continue;
        // AccessKit maps a ListBoxOption to AXStaticText on macOS. Include
        // actionable options, without treating free text as controls.
        if ([role isEqualToString:NSAccessibilityStaticTextRole]) {
            if (![[node accessibilityRole] isEqualToString:NSAccessibilityListRole] ||
                ![child respondsToSelector:@selector(isAccessibilitySelectorAllowed:)] ||
                ![child isAccessibilitySelectorAllowed:@selector(accessibilityPerformPress)]) continue;
        }
        if (![role isEqualToString:NSAccessibilityGroupRole] && ![role isEqualToString:NSAccessibilityWindowRole]) {
            NSDictionary *control = parity_control(host,child,NO);
            if (control) [controls addObject:control];
        }
        parity_children(host, child, seen, controls);
    }
}

static void parity_window_children(id node, NSHashTable *reached) {
    if (!node || [reached containsObject:node]) return;
    [reached addObject:node];
    if (![node respondsToSelector:@selector(accessibilityChildren)]) return;
    for (id child in [node accessibilityChildren]) parity_window_children(child, reached);
}

void parity_accessibility(NSView *host, const char *output) {
    @autoreleasepool {
        ShipFields *state = fieldsFor(host);
        NSMutableArray *controls = [NSMutableArray array];
        NSHashTable *seen = [NSHashTable hashTableWithOptions:NSHashTableObjectPointerPersonality];
        // Walk the live window. Native field cells are measured separately
        // below, and standard macOS window controls are outside the scene.
        for (id child in state.windowControls) [seen addObject:child];
        for (id child in host.accessibilityChildren) [seen addObject:child];
        parity_children(host, host.window, seen, controls);
        // Check that VoiceOver can find each native field through the window,
        // independently of the harness's knowledge of painted field objects.
        NSHashTable *reached = [NSHashTable hashTableWithOptions:NSHashTableObjectPointerPersonality];
        parity_window_children(host.window, reached);
        NSMutableArray *fields = [NSMutableArray array];
        NSMutableArray *inputs = [state.visible mutableCopy];
        for (NSScrollView *editor in state.editors.allValues) [inputs addObject:editor.documentView];
        [inputs addObjectsFromArray:state.activeControls.allObjects];
        for (NSView *input in inputs) {
            if (input.hiddenOrHasHiddenAncestor) continue;
            id cell = NSAccessibilityUnignoredDescendant(input);
            NSMutableDictionary *control = [parity_control(host,cell,YES) mutableCopy];
            control[@"reachable"] = @([reached containsObject:cell]);
            if (control) [fields addObject:control];
        }
        NSDictionary *tree = @{@"controls":controls,@"fields":fields};
        NSData *json = [NSJSONSerialization dataWithJSONObject:tree options:0 error:NULL];
        NSCAssert([json writeToFile:@(output) atomically:YES], @"Could not record the accessibility controls");
    }
}

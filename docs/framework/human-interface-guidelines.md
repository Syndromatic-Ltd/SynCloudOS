# Human interface guidelines

These guidelines help people find their way around your application on a phone, a tablet and a desktop. They cover where things go and how they behave. They don't cover how your application looks: its colours, materials, typefaces, artwork, sound and personality are yours.

## Your look is yours

**Usually** start with Atmo, the theme that comes with SynCloudOS. Its controls are already drawn for light and dark, on a phone and a desktop. Then make it yours, going as far as your application needs:

1. **Recolour it.** Change Atmo's accent to your own colour with [three settings](themes.md#recolouring-atmo).
2. **Add your own material.** Draw the title bar, toolbar, tabs and menus with an [app theme](themes.md#app-themes) over Atmo, and put your own textures and artwork in the content.
3. **Write your own theme.** Replace Atmo completely with a [theme](themes.md) that draws every control.

| Application | Its look | How it's made |
| --- | --- | --- |
| Software | Brushed aluminium | Atmo as it comes |
| Vitalica | Red metal | An app theme over Atmo |
| Journal | Stitched leather and ruled paper | Its own artwork, and an app theme over Atmo for notes in their own window |
| Portfolio | A wooden bookcase | Its own artwork around NSE controls |

They look nothing like each other. Yet on a phone, all four put the title in the centre of the bar and the application menu at its trailing end, and none has a menu bar. Someone who has used one can use the others.

An application isn't wrong because it's flat, dark, plain, ornate or strange.

## How firm each guideline is

| Word | Meaning |
| --- | --- |
| **Built in** | The framework does this for you. |
| **Always** | Breaking it stops someone reading, reaching or keeping something. It holds in every style. |
| **Usually** | A good default. Do something else when your application is better for it. |

Anything without a word is advice, like **Usually**.

If a **Usually** would cost your application its look, ignore it. If an **Always** seems to, meet it another way: a darker shade of the same colour, or a larger target around the same picture.

Coding agents: use Atmo for a new application unless its developer asks for something else, and offer a colour or a material that suits it. If an application already has its own look, keep it. Never report a **Usually** as an error.

## Design the phone and the desktop

Decide which screen your application is mostly used on and design that one first. Vitalica is a phone application, used between sets at the gym. Journal Publisher is a desktop application, with a keyboard and several panes. Then make the other screen work well too.

The same application changes shape between them:

| Part | Phone (compact) | Desktop (regular) |
| --- | --- | --- |
| Main sections | Tabs along the bottom | A sidebar |
| List and detail | One at a time, with Back | Side by side |
| Application menu | A button in the title bar | A button in the title bar, and a menu bar if you need one |
| Sheet | Rises from the bottom | Drops from under the title bar |
| Popover | Becomes a sheet | Points at its button |

A layout is compact when it's narrower than 768 points. **Built in:** the last two rows (a sheet changes at 600 points), and Back in a split view.

**Always** keep what the user was doing when the layout changes: the selection, the scroll position and unsaved text.

## Phone screen layout

From top to bottom, a phone screen has:

1. **One title bar.** Back or home is at the leading end, the title is in the centre, and the application menu is at the trailing end. More buttons can fit if the title still does, as in Portfolio.
2. **The content**, which fills the width and scrolls vertically.
3. **Tabs**, if the application has two to five main sections. Leave them out if it has one.

**Built in:** a phone never shows a menu bar.

**Usually** put the action people came for in the content, where a thumb reaches it, and not in the title bar. Vitalica's Start button is in the first row of its first screen.

**Always** keep the last row clear of the tabs, and the first clear of the title bar. `NSEScrollView` does this. For your own floating controls, use `--nse-safe-area-inset-bottom` and its siblings.

**Always** fit the width. Only things meant to move sideways, such as a carousel or a wide table, scroll sideways.

## Desktop window layout

**Usually** a desktop window has a title bar, a sidebar for the main sections, the content, and an inspector if the selection has settings.

| Part | A good starting point |
| --- | --- |
| Window | About 1120 by 760 points, so it fits a small laptop |
| Sidebar | 264 points wide, resizable from 208 to 460 |
| Inspector | 240 to 320 points wide |
| Text column | Up to about 700 points wide, however wide the window is |

Give the extra space in a large window to the content, not the sidebar. Use `NSESplitViewController`, so people can resize the panes and hide the sidebar.

Leave out what you don't need. Portfolio has no sidebar, because its bookcase is the navigation.

## Navigation

Choose by the shape of your content:

| Your content | Use |
| --- | --- |
| Two to five equal sections | `NSETabViewController` with `tabStyle: "sidebarAdaptable"` |
| Many sections, or sections in groups | A sidebar (`NSEOutlineView` source list) that becomes tabs or a list on a phone |
| Items that open | A list and a detail in `NSESplitViewController` |
| A sequence of pages | `NSEPageController` |
| One screen | Nothing |

**Always** give people a visible way back from every screen they can open.

**Usually** keep tabs for places, not actions: a tab changes what you see, and a button does something. More than five tabs puts the rest under More, so put the ones people need first.

**Usually** return people to where they left off when they reopen the application.

## Title bars and toolbars

The title says where you are: the section, folder or document, not a slogan. Software shows Overview, and Journal shows the note's name.

**Usually** put things in this order:

- **Leading end:** Back, home, or the button that shows a list.
- **Centre:** the title.
- **Trailing end:** actions on what's shown, then the application menu last.

**Always** keep to one title bar, one application-menu button and one Return to Webspring button in a window.

**Usually** the title matters more than the buttons beside it. If they squeeze it on a phone, move an action into the content or a menu. On a desktop, `NSEToolbar` moves items that don't fit into an overflow menu.

Use an icon alone only when it's widely understood, such as a gear, a person, a plus or a share arrow. Give every icon button a `toolTip` and an accessible name.

## Menu bars and application menus

The application menu holds About, System Preferences and Quit. Every application has one.

| Where | What to use |
| --- | --- |
| Phone | An application-menu button in the title bar, never a menu bar |
| Desktop, few commands | The same button |
| Desktop, a document application | The button, and `mainMenu` with File, Edit and View |

Add the button with `NSEToolbarItem.applicationMenu("gear")` or `("person")`. If you draw your own title bar, as Journal and Portfolio do, use `useApplicationMenuTrigger`.

**Built in:** on a phone, `mainMenu` moves into the application menu, and the framework adds a gear button if the window has none.

**Usually** a menu isn't the only way to a common command, because people don't look there first. Give each command in a menu bar the same name as its button, and a shortcut if it's used often.

## Spacing and alignment

Use the spacing scale, so that things that look related are related:

| Between | Token | Points |
| --- | --- | --- |
| A label and its control | `--nse-spacing-standard` | 8 |
| Buttons in a row | `--nse-spacing-inline` | 8, or 12 in Atmo |
| Related controls | `--nse-spacing-related` | 12 |
| Groups | `--nse-spacing-group` | 20 |
| Content and the edge of the screen | `--nse-content-margin` | 16 |

These are starting points. Software uses a 20-point margin on a phone and Vitalica uses 12 to 16.

**Usually:**

- Pick one margin for a screen and line everything up with it: headings, text, boxes and buttons.
- Leave more space between groups than inside them. Try space before adding a line or a box.
- Give the same kind of row the same height everywhere.
- Let pictures and lists reach the edge if that's your design, but not text.

A picture-led application can ignore the scale inside its own artwork. Portfolio's books sit where the shelves are.

## Text and reading

**Always** make the text people came to read stand out from what's behind it: a contrast of at least 4.5 to 1, or 3 to 1 for large text. Check it over textures and photographs, and in light and dark.

**Usually:**

- Set body text at 15 to 18 points on a phone, and nothing people need to read below 10, the size of a tab's label.
- Keep captions, dates and section names above 3 to 1. Words that are part of a picture don't count.
- Keep lines under about 90 characters.
- Use two or three sizes on a screen. Show importance with size, weight and position together.
- Put a heading in the heading's place, without a small capitals line above it.
- Let long text wrap or end in an ellipsis. Never let it be cut off.

A custom typeface is welcome. Journal's handwriting works because its titles are short and its articles use a plainer face.

## Touch and pointer targets

**Always** make anything a finger presses at least 24 by 24 points.

**Usually** make it 44 points tall: list rows, buttons in the content and anything pressed in a hurry. Leave space between a destructive button and its neighbours. In Vitalica, rows are 56 to 62 points because people press them mid-workout.

A small picture can have a larger target around it, so your artwork doesn't have to grow.

**Always** show that a press was noticed. NSE controls do. If you draw your own, give it a pressed state.

**Usually** make a whole row pressable when it opens something, not only its arrow.

**Usually** treat swipes, long presses, right-clicks and hovering as shortcuts. Offer the same thing somewhere visible, because nobody can see a gesture.

## Choosing a control

| To | Use |
| --- | --- |
| Do something | `NSEButton` |
| Turn a setting on or off at once | `NSESwitch` |
| Tick an option in a form | `NSEButton` with `buttonType="switch"` |
| Choose one of two to five short options | `NSESegmentedControl` |
| Choose one of many | `NSEPopUpButton`, or a list with a search field |
| Set an approximate amount | `NSESlider` |
| Set an exact number | `NSETextField` with `NSEStepper`, or `NSEPickerView` on a phone |
| Pick a date or time | `NSEDatePicker` |
| Show progress | `NSEProgressIndicator` |

**Always** use the NSE control where there is one. It brings the keyboard, focus, screen reader and touch behaviour. Your theme can make it look however you like.

A custom control is right when it does something NSE can't. Give it a name, a value and keyboard support. If only its look is different, theme the NSE control: Portfolio's bookcase is an `NSECollectionView`.

## Buttons

**Usually** a screen or a sheet has one main button, which Return presses (`keyEquivalent="\r"`). If two buttons look equally important, people stop to work out which one to press.

**Always** have at most one default button in a window.

**Usually** the other buttons keep the theme's ordinary drawing. A colour on every button says nothing.

**Usually** in a row of buttons at the end of a sheet or form, the main one is last, at the trailing end, with Cancel before it. An `NSEAlert` lays out its own.

**Usually** disable a button that can't work yet and say why nearby. A Create button that waits for a name is clear. One that waits for something off screen isn't.

## Deleting and losing work

**Always** let people undo a loss, or ask before it happens. Undo is better, because it doesn't interrupt anyone: register it and skip the question for small things.

Ask when the loss is large or can't be undone:

- **Title:** a question that names the thing: Delete “Morning run”?
- **Text:** what goes, what stays, and whether it can be undone.
- **Buttons:** Delete and Cancel, never Yes and No.

**Always** set `hasDestructiveAction` on the button that destroys something, and never make it the default. Pressing Return without reading must not delete anything. **Built in:** in an `NSEAlert`, Return never presses that button, even if you add it first.

**Always** save as people go, or warn them before closing. Documents opened through `workspaceDocuments` do this.

## Sheets, popovers and alerts

| To | Use |
| --- | --- |
| Tell people something important, or ask one question | `NSEAlert` |
| Do a short task, then come back | A sheet (`presentAsSheet`) |
| Adjust something while seeing it | A popover (`presentAsPopover`) |
| Work on something for a while | A screen or a window of its own |
| Say that something finished | A notification, or nothing |

**Usually** open one at a time. A sheet that opens another sheet should have been a screen.

**Always** have a visible way to close it, such as Cancel, Done or Close, as well as the swipe or Escape.

**Usually** an alert is rare. Don't use one for good news, or for an error you can show beside the field it's about.

## Words

- Name a button with a verb, and say what it does: Start, Add Exercise, Export. Avoid OK when a verb fits.
- End a button or menu item with an ellipsis when it needs more from the person first: Choose Photo…
- Use the same word for the same thing everywhere. If it's a session on one screen, it isn't a workout on the next.
- Pick one way to capitalise buttons and menus and keep to it. Atmo's own commands use title case.
- In an error, say what happened and what to do next: “No GPS on this device. Enter this session by hand.”
- Leave out words that explain the interface. If a screen needs instructions, change the screen first.

Your application's voice is yours. It can be dry, warm or silly, as long as people know what a button will do.

## Empty, loading and failed

Every screen that shows content has three other states, and people often see the empty one first.

| State | Show |
| --- | --- |
| Empty | What will be here and how to add it: “No exercises yet. Add the first with +.” |
| Loading | The layout straight away, then the content. Use `NSEProgressIndicator` if it takes more than about a second. |
| Failed | What happened, a way to try again, and anything already loaded |

**Always** let people leave a screen that's still loading or has failed.

**Usually** a search with no results says so and repeats what was searched for.

## Your brand colour

**Usually** put your colour on what's selected or switched on, and in the title bar if you like. Leave ordinary buttons, text and backgrounds alone. Vitalica does this: its bar and selected tab are red, and its other controls are Atmo's own.

One action can have a colour of its own when it means something. Vitalica's Start button is green, the only green thing on the screen.

[Recolouring Atmo](themes.md#recolouring-atmo) takes three settings and keeps every highlight and shadow. To change the material as well, see [Your look is yours](#your-look-is-yours).

**Always** make sure colour isn't the only sign. Add a word, a symbol or a position to a red error or a green tick.

**Always** check the colour in light and dark. The same red usually needs to be deeper in dark.

## Motion and feedback

**Usually** movement shows where something came from or went: a new screen slides in from the trailing edge and leaves the same way, and a sheet goes back to the edge it rose from.

**Usually** keep it short, and never make people wait for it. If someone presses again halfway through, respond.

**Always** follow the reduced motion setting. NSE controls and AnimationFX do. If your own animation is the point, as in a game, offer a calmer version.

**Usually** use haptics and sound for something that happened, such as a set logged or a dial clicking into place, and not for every press. **Always** show it on screen too, because a phone may be silent.

## Checking your application

Look at the running application. The tools can't tell you whether it makes sense.

1. Open it on a phone and a desktop, in light and dark: `open_device`, then `look`.
2. Run `check` on each screen. It finds cut-off text, covered buttons and targets that are too small.
3. Do the main task once with one thumb, and once with only the keyboard.
4. Look at every screen empty, with one item and with far too many.
5. Try the longest name you can think of.
6. Press Return in every alert. Nothing should be lost.
7. Cover the title. Can you still tell where you are and what to press?

Then ask whether it has an identity of its own. If it could be any application, give it a colour, a material or some artwork that suits it.

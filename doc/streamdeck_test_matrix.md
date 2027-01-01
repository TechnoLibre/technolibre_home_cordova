
# Stream Deck Mobile — Hardware Test Matrix

These checks must be run by hand against each physical device before a release.
There is no CI runner with hardware, so this is the safety net.

## Setup

- USB OTG cable or powered hub plugged into the device under test.
- Build install: `npm run build && npx cap sync android && cd android && ./gradlew installDebug`
- A running ERPLibre Home Mobile build with `StreamDeckPlugin` registered.

## Checklist (per physical deck)

For each of: Original v1, Mini, Original v2, MK.2, XL, XL v2 (PID 0x008f),
Plus, Neo.

- [ ] Plug deck in with app **closed**. App should launch via the USB
      ATTACHED intent-filter and show the deck in `listDecks()`.
- [ ] Plug deck in with app **open**. One dialog only, the system's "Open
      ERPLibre to handle …?"; accept it: the deck lights with its
      keys within 1 s, and the journal shows no `permission_timeout`.
- [ ] `setBrightness` 0, 50, 100 — visible difference at each level.
- [ ] `setKeyImage` with the chequerboard test pattern (red/blue, key
      index drawn on top) for every key. Visual check: every key shows
      its index in the right place.
- [ ] Press every key once — `keyChanged {pressed:true}` then
      `{pressed:false}` reported with correct key index.
- [ ] Without a saved layout: key 0 opens a new note, key 1, right of it
      on the first row, opens the gallery, keys 2–4 show only in an open
      note. Applying Notes or Mixed puts the gallery there too.
- [ ] In an open note, press the deck's audio key: an audio entry is added
      and records at once; the key turns into « Stop » (⏹️ on red), and the
      video key does nothing meanwhile. Press « Stop »: the recording ends,
      the entry can be played, the key is audio again. Same with the video
      key: the camera opens recording, « Stop » on the deck ends it and the
      video lands in the note.
- [ ] In an open note, press the video key, then at once again while the
      camera opens: the key reads « Stop » from the first press, the second
      press cancels the recording, the camera stays open, and the note has
      one video entry only. Same with the audio key while Android asks for
      the microphone the first time: one audio entry, which stops as soon
      as it records.
- [ ] With a note open, switch to another app and press the deck's audio
      key, then its video key: nothing records, and the Stream Deck log
      reads « not started, app hidden ».
- [ ] Applications › Gallery with 12 photos or fewer (MK.2): the deck shows
      the thumbs and « Retour », with « Préc. » and « Suiv. » blank. With
      more photos than thumb keys: « Suiv. » shows the next page, « Préc. »
      comes back, and each is blank on the first and the last page.
- [ ] Applications › Gallery with received photos (Gallery › ⋮ › « Receive
      photos over the network »): the deck's first thumbs are the received
      photos, then the notes'; a thumb opens the same photo on the phone.
      Locked, the thumbs stay neutral as for the notes' photos.
- [ ] Apply Music in Options › Stream Deck › Keys and pages: the deck
      repaints within 1 s; play/pause shows the player's state; an album
      key shows its cover; the same album key pressed twice goes on
      without starting over.
- [ ] With two pages: the page key moves to the next page and back;
      unplug and replug: the deck comes back on the same page.
- [ ] Keys and pages with two pages: both show one under the other, each
      key in the editor looking as on the deck (icon, label, cover, page
      key reading « 1/2 »). Tap the second page's name: it is framed and
      the deck shows it. On a Neo, the strip between « Prev. » and « Next »
      shows the song playing (else a sample) and each touch point glows in
      its light's colour; on a Plus, the screen and four dials show.
- [ ] Keys and pages, the deck plugged in: « Live » shows the page the
      deck is on and its keys as on the deck (upright, also on a Neo);
      press a page key on the deck, then play a song: the live view
      follows within a second (keys, strip or LCD). Unplug the deck: the
      preview comes back and « Live » says no deck is plugged in. Plug
      it in again: the preview stays until « Live » is chosen again.
- [ ] Keys and pages, « Live », the deck plugged in: tap a play/pause
      key on screen: the music plays or pauses as with the deck, the key
      sinks and the phone vibrates; hold a key: it acts once, as a key
      held on the deck. Tap a page key: the deck and the view turn to the
      next page. Tap the « Note » key: a new note opens; Back returns to
      the editor in « Live ». A scroll started on a key presses nothing.
- [ ] Neo, « Live »: tap « Next » on screen: the next track plays and the
      right LED flashes, as the touch point does. Plus, « Live »: drag a
      dial sideways: the volume steps; tap the dial: the event log shows
      « dialPressed: dial=… on screen »; tap the strip: play or pause.
      TalkBack reads « Press: » and the key's action; with a keyboard,
      Enter presses, Shift+Enter holds, the arrows turn a dial.
- [ ] « Live » over the lock screen, the phone locked and the deck kept
      lit (the plugin runs the keys): tap a key on screen: it neither
      sinks nor vibrates, nothing runs, and the status line says the phone
      runs the deck's keys; unlocked, the next tap presses and the line
      clears.
- [ ] Keys and pages, deck plugged in: hold a key about a third of a
      second, it lifts (and the phone ticks); drag it over another key:
      a bar marks where it lands and the keys in its way slide; drop it:
      the deck shows the new order within 1 s. Drag a key onto a full
      page: its last key goes to the next page (a page added if needed).
      A page key never moves when the others shift, and a drop on it is
      refused. Near the bottom edge the pages scroll by themselves; a swipe
      started on a key still scrolls. « Undo » puts the deck back as it
      was. Move a key, then rename its page before « Undo » goes:
      « Undo » goes at once, and the name stays. On an XL with a phone
      upright, hold a lifted key at the right side of a page's grid: the
      grid scrolls to its last columns, and the key drops there.
- [ ] Keys and pages, page 1 at the top of the screen: lift a key and
      move it between another key and the page's name: the grid never
      moves, and a finger held still keeps its mark. With a key's panel
      open on page 1, a key lifted on page 2 stays under the finger.
- [ ] Keys and pages: tap a key, « Move… », « Down »: it moves one row
      down and stays chosen; « To Page 2 » sends it to page 2's first
      free slot; TalkBack reads each step, the edge ones as unavailable.
      « Undo » puts it back, still chosen. With a keyboard, hold Alt and
      → on the first key of a row: it steps one slot per repeat up to
      the row's end, never back, and stays chosen.
- [ ] (Neo, Plus, Mini) Apply Mixed: page 1 holds only the note keys,
      page 2 the transport and the volume, page 3 shuffle and repeat
      before the albums; the page key of page 3 leads back to page 1.
      On the 15- and 32-key decks (v1, v2, MK.2, XL, XL v2), one page:
      the notes, the transport, then shuffle and repeat ahead of the
      albums, each on its own row.
- [ ] Remove the album's library root: its key shows a question mark and
      plays nothing.
- [ ] Options › Sleep: under « Prevent sleep », the « Stream Deck while
      the phone sleeps » group holds three choices, « Goes dark », « Stays
      lit, every key working » and « Stays lit for music », then « Keep
      the phone awake while a deck is connected » and « A deck key press
      turns the phone's screen on », each hint saying what it does and its
      battery cost; Options › Stream Deck only points there. Choosing a
      « Stays lit » checks « Keep the phone awake… », with a line saying
      so; unchecking that one sets the deck back to « Goes dark ».
- [ ] « Goes dark » chosen: switch to another app
      (home button, or the recent apps): the deck stays lit, its keys work
      and their faces follow the player. Turn the screen off: the deck goes
      dark. Turn it on, at the lock screen or in the other app: the deck
      lights again with its current keys.
- [ ] « Goes dark » chosen, « Keep the phone
      awake while a deck is connected » on: turn the screen off, the deck
      goes dark. Press Note: the deck lights with its keys and no note
      opens (the log reads « deck lit, key not run »); press a page key:
      the page turns. Leave it 30 s: dark again. With « A deck key press
      turns the phone's screen on » on too, the press on the dark deck also
      turns the screen on and shows the app over the lock screen.
- [ ] « Stays lit for music » chosen, Music applied, an album playing:
      turn the screen off. The deck stays lit; play/pause, next, previous,
      volume, shuffle, repeat and the album keys work and their faces
      follow the queue; the page key turns the pages. Note, the gallery and
      the library keys show 🌙 and do nothing (the log reads « screen off,
      music only »); no press turns the screen on, « A deck key press turns
      the phone's screen on » checked or not. Turn the screen on: the 🌙
      keys get their faces back.
- [ ] « Stays lit for music », « A deck key press turns the phone's
      screen on » checked, Music applied: start an album, pause it from the
      deck, turn the screen off, then press another album key. The album
      plays and the screen stays off, the app never shown over the lock
      screen.
- [ ] « Stays lit for music », « A deck key press turns the phone's
      screen on » checked: lock the phone, unplug the deck, plug it back.
      The screen stays off, the app never shown over the lock screen.
      Choose « Stays lit, every key working » and do it again: the screen
      turns on and shows the app over the lock screen.
- [ ] Either « Stays lit » choice, the app not exempt from battery
      optimization: Options › Sleep shows a warning under the choices and
      « Open the battery setting ». The button opens the system list; take
      the app out of battery optimization, come back: the warning is gone.
      « Goes dark » never shows it.
- [ ] « Stays lit for music », the app exempt, the deck plugged in and no
      charger: pause the music from the deck and leave the phone still,
      screen off, for over an hour (or force deep Doze with
      `adb shell dumpsys deviceidle force-idle`). Play/pause on the deck
      still starts the music, the screen off.
- [ ] (Neo, Plus) « Stays lit for music », an album playing, screen off:
      the Neo's strip and the Plus's LCD keep counting the time down and
      follow a track change made from the deck.
- [ ] « Stays lit for music », the app just started, nothing played yet:
      turn the screen off, start an album from the deck within the minute,
      then wait over 2 minutes. Play/pause pauses at the first press, next
      and previous change track. Turn the screen on and stay at the lock
      screen over a minute: the music keys still act at once. Unlock:
      nothing runs again.
- [ ] « Stays lit for music », an album playing: turn the screen off and
      wait over 2 minutes. Play/pause, next, previous, volume up and down,
      shuffle and repeat on the deck act at once, the screen off, and the
      play/pause, shuffle and repeat keys change face; logcat (tag
      `StreamDeckPlugin`) shows « native media press <action> » for each.
      (Neo) The strip keeps counting the time down each second, at the
      lock screen too, and follows a track change made from the deck; at
      the end of the album
      it goes black. Unlock: nothing runs again at once, and the deck's
      faces and strip match the player. Do it again with « Stays lit,
      every key working ». Note in tasks/ which line logcat shows 90 s
      after the screen went off: « page alive » or « page suspended ».
- [ ] (Neo) « Stays lit for music », the music profile, an album
      playing: turn the screen off and wait over 2 minutes. The page key
      turns to the second page at once, its keys drawn in one go; logcat
      shows « native page press page_next: page 1 ». Press it twice
      quickly: the deck ends on the page of the last press, without
      flicker. On a page holding media keys (volume, shuffle, repeat on
      the first page of the Neo), they act at once and change face. On
      the second page, press an album key other than the one playing:
      that album starts, the screen staying off; logcat shows « native
      album press: done ». Pause, then press an album key again: it
      starts too (through the transparent activity, or bound 1.5 s
      later; note which in tasks/). Unlock on the second page: the deck stays on it, the app does not
      jump back to the first page, and the faces match the player. Do it
      again with « Stays lit, every key working », then on a Stream Deck
      MK.2 or XL with a layout of several pages (Options › Stream Deck ›
      Keys and pages).
- [ ] « Stays lit for music », an album playing, the gallery open with
      its thumbnails on the deck: turn the screen off. The home page
      replaces the thumbnails at once, before the media keys show the
      player's state; no thumbnail stays on the deck.
- [ ] « Stays lit, every key working », the home page on the deck:
      unplug the deck, open the gallery, plug the deck back, then lock
      the phone. The gallery's lock faces stay on the deck, no home key
      is drawn over them, and a press of a former media key does
      nothing natively.
- [ ] « Stays lit, every key working », screen off for over 2 minutes:
      press a note key a few times, then unlock. Nothing
      runs at once at the unlock: the Stream Deck journal shows « stale
      press dropped » for each of these presses.
- [ ] (Plus) « Stays lit, every key working », an album playing, screen
      off for over 2 minutes: touch the LCD twice and turn a dial a few
      notches, then unlock. Neither play/pause nor the volume jumps at
      the unlock: the journal shows « stale touch dropped » and « stale
      turn dropped ».
- [ ] « Stays lit for music », Applications › Gallery open, phone with a
      PIN: turn the screen off. The deck shows its music keys, not the
      gallery; turn the screen on at the lock screen: the gallery comes
      back with 🔒 and « Retour » only, no thumbnail, until unlocked.
- [ ] « Stays lit for music », an audio recording running in an open note:
      turn the screen off; the deck's « Stop » still ends the recording.
- [ ] Applications › Gallery with more photos than thumb keys, then switch
      to another app, screen on: « Suiv. » and « Préc. » turn the deck's
      pages there too; back in ERPLibre, a thumb opens the photo it shows.
- [ ] Phone with a PIN, Applications › Gallery open, « Stays lit, every
      key working » chosen: lock the phone. The deck shows 🔒 and
      « Retour » only, no thumbnail; « Suiv. » and the thumb keys do
      nothing. Turn the screen on at the lock screen: still no thumbnail.
      Unlock: the thumbnails come back on the page left. Music keys play
      and pause throughout; in an open note, the audio and video keys
      record nothing while locked.
- [ ] « Goes dark » chosen, ERPLibre behind
      another app: lock the phone for 30 minutes, then unlock into the
      other app without opening ERPLibre. The deck lights again and its
      keys answer (a deck that went quiet over the sleep restarts once, its
      keys black for a moment, then repainted).
- [ ] Phone locked, « Stays lit, every key working » chosen, Music
      applied with two pages: the page key shows the next page on the
      deck; play/pause, shuffle, repeat and the playing frame follow the
      queue as it moves on.
- [ ] Phone locked, « Stays lit, every key working » chosen, player stopped: press an album key, once
      with the lock screen lit and once with the screen off, under each
      choice of « Media tags, phone locked ». With « Play without
      unlocking », the album plays with the phone locked. With « Ask to
      unlock », Android's unlock prompt shows first and the album plays
      once the phone is unlocked. Should it not, the « playback could not
      resume » notice shows; it never fails silently. Note in tasks/
      which, per choice and screen state.
- [ ] (Neo, Plus) Play an album: the Neo's strip shows the title, the
      album, « Track n of N » and the time left counting down each second;
      the Plus's LCD shows the same with the album cover. Pause: ⏸ before
      the time, which stands. Stop at the end of the album: the Neo's strip
      goes black, the Plus's LCD shows its own text again. Nothing playing:
      neither screen changes.
- [ ] (Plus only) With an album playing, a short touch on the LCD pauses
      it, another plays it; turning a dial raises or lowers the volume.
- [ ] (Plus only) Rotate each dial ±5 ticks — `dialRotated` events with
      correct sign.
- [ ] (Plus only) Press each dial — `dialPressed` true/false events.
- [ ] (Plus only) Tap, long-press, and drag on LCD — `lcdTouched`
      events with type and coordinates.
- [ ] (Neo only) Tap each capacitive touch point once: the journal shows
      one `neoTouched` line per tap, `index=0` for the left point and
      `index=1` for the right one.
- [ ] (Neo only) An album playing from its second track: the left touch
      point plays the previous track, the right one the next, on every
      page of the deck, with « Stays lit for music » screen off too. With
      Applications › Gallery open, screen on, they do nothing. Nothing
      queued: they do nothing.
- [ ] (Neo only) « Stays lit for music », an album playing from its
      second track: turn the screen off and wait over 2 minutes. The left
      touch point plays the previous track, the right one the next, at
      once, the screen off and at the lock screen; logcat (tag
      `StreamDeckPlugin`) shows « native media press media_previous » or
      « media_next » for each tap. Turn to page 2 with the page key, the
      screen still off: the touch points change the track the same way
      and the deck stays on page 2. Unlock: no track change runs again,
      the deck still on page 2.
- [ ] (Neo only) Options › Stream Deck › « Neo touch point lights », the
      defaults: an album playing from its first track, only the right
      point glows, in the music keys' pink; on the last track only the
      left one. A tap on a point, or « Prev. »/« Next » on the deck,
      flashes its side pure white at full brightness for about a third of
      a second. Each choice of the page shows at once on the deck:
      « Dark », « Always glowing », « White », the flash off, the
      brightness at 10 % (the glow dimmer, the flash still pure white at
      full brightness). Unchecked, both points stay dark and still change
      the track.
- [ ] (Neo only) « Goes dark », screen off: both points go dark with the
      deck and come back with it. « Stays lit, every key working », screen
      off: they keep glowing. Unplug the Neo and plug it back in: both
      points glow again as before. Close the app from the recent apps:
      both points go dark.
- [ ] (Neo only) « With the music » on « Colours from the frequencies »
      (the default), a song with a marked bass line playing: both points
      change colour with the song, red-orange on the bass, greener on
      voices, bluer on cymbals, brighter when it is loud; a song led by
      its bass and one led by its cymbals show plainly different
      colours, not the same green. In step with what is
      heard (no visible lead or lag). Drag the seek bar, or skip from the
      notification: the colours follow again within a second. Pause:
      within a second the points go back to their glow. « Bass on the
      left, treble on the right »: the left point lights orange on the
      bass and the kick, the right one blue on cymbals and voices, each on
      its own rhythm, both lit through most of a song.
      « A flash on each beat » and « Intensity only » each show at once;
      a sensitivity at 90 % lights a quiet song more than at 10 %. A tap
      still flashes its side over the music. Android never asks for the
      microphone.
- [ ] (Neo only) « Light / sound offset » (150 ms by default), a song
      with a marked beat playing: lower it by 25 ms steps while the light
      comes after the kick, raise it while it comes before, until light
      and sound match; at 0 ms the light leads or matches, at 400 ms it
      plainly lags. Note in tasks/ the phone and the value kept.
- [ ] (Neo only) Battery: « Not with the music », or the lights off,
      play an album for 30 minutes screen off with « Stays lit, every key
      working »; then the same with « Colours from the frequencies ». Note
      in tasks/ the battery drop of each run: the music should cost only a
      few percent more.
- [ ] (Neo only) Options › Sleep shows a fourth choice, « Stays lit for
      music, with the Neo's lights », its ⚙ opening the lights' settings
      (Back returns to Options › Sleep). Choose it, an album playing, lock
      the phone: the screen stays off, the keys behave as with « Stays lit
      for music » (🌙 on note and gallery keys), and both touch points keep
      their lights: they follow the music, a tap changes the track and
      flashes, and the right one goes dark at the album's last track once
      paused. Choose « Stays lit for music » again: screen off, the lights
      go dark, the touch points still change the track.
- [ ] (Neo only) « Stays lit for music, with the Neo's lights »,
      Applications › Gallery open, an album playing: lock the phone and
      wait over 2 minutes. The deck shows its music keys; play/pause, the
      track keys and both touch points still work at once, the lights
      follow and flash, and nothing replays at the unlock.
- [ ] (Neo only) « Stays lit for music, with the Neo's lights », the
      lights' defaults, an album of three tracks playing from its first:
      lock the phone and wait over 2 minutes, the screen off. Tap the
      right point twice: each tap changes the track and flashes the right
      side at once; on the second track both points glow, on the last
      only the left one. Tap the left point: it flashes, and both glow
      again. A song with a marked bass line: the colours still follow
      it. Turn to page 2 with the page key and back: the glow stays as it
      was. Turn the flash off in the lights' settings and do it again: no
      flash. Unlock: the glow matches the queue.
- [ ] `reset` clears all images.
- [ ] Unplug deck — `deckDisconnected` fires within ~500ms.
- [ ] Replug — `deckConnected` fires; `deckId` (serial) is the same as before.
- [ ] Replug with the phone **locked**, wait, unlock, accept the dialog: the
      deck lights within 1 s. Leave the dialog more than 30 s first: the
      journal names the request permission button, and accepting afterwards
      still lights the deck.
- [ ] Replug with the app in the **background**, accept the dialog: the app
      comes forward and the deck lights.
- [ ] Replug, tick "always open" in the dialog, accept; replug again: no
      dialog, the deck lights by itself.
- [ ] Replug with the app in the foreground, cancel the dialog: no second
      dialog, on that return or a later one; within about 1 s the journal
      names the request permission button, which shows one dialog and
      lights the deck once granted.
- [ ] Split screen, the app in one pane: replug, then tap the app's pane
      while the dialog shows in the other: no journal line before 30 s;
      accept the dialog: the deck lights.
- [ ] Two decks, « Stays lit, every key working » chosen and « A deck key press
      turns the phone's screen on » on: one open, lock the phone, plug the other,
      press a key on the first: the app shows over the lock screen; no
      journal line for the second before 30 s.

<!---------------------------->
<!-- multilingual suffix: en, fr -->
<!-- no suffix: en -->
<!---------------------------->

<!-- [en] -->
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

<!-- [fr] -->
# Stream Deck Mobile — Matrice de tests matériels

Ces vérifications doivent être passées à la main sur chaque appareil physique
avant une publication. Aucun exécuteur d'intégration continue ne dispose du
matériel : c'est ici le filet de sécurité.

## Préparation

- Câble USB OTG ou concentrateur alimenté branché sur l'appareil testé.
- Installation de la version : `npm run build && npx cap sync android && cd android && ./gradlew installDebug`
- Une version d'ERPLibre Home Mobile en cours d'exécution avec `StreamDeckPlugin` enregistré.

## Liste de contrôle (par deck physique)

Pour chacun de : Original v1, Mini, Original v2, MK.2, XL, XL v2 (PID 0x008f),
Plus, Neo.

- [ ] Brancher le deck avec l'application **fermée**. L'application doit se
      lancer via le filtre d'intention USB ATTACHED et afficher le deck dans
      `listDecks()`.
- [ ] Brancher le deck avec l'application **ouverte**. Un seul dialogue, celui
      du système « Ouvrir ERPLibre pour gérer … ? » ; l'accepter : le
      deck s'allume avec ses touches en moins d'une seconde, et le journal ne
      montre aucun `permission_timeout`.
- [ ] `setBrightness` 0, 50, 100 — différence visible à chaque niveau.
- [ ] `setKeyImage` avec la mire en damier (rouge/bleu, index de touche dessiné
      par-dessus) sur chaque touche. Vérification visuelle : chaque touche
      affiche son index au bon endroit.
- [ ] Presser chaque touche une fois — `keyChanged {pressed:true}` puis
      `{pressed:false}` rapportés avec le bon index de touche.
- [ ] Sans disposition enregistrée : la touche 0 ouvre une nouvelle note,
      la touche 1, à sa droite sur la première rangée, ouvre la galerie, les
      touches 2–4 n'apparaissent que dans une note ouverte. Appliquer Notes
      ou Mixte y met aussi la galerie.
- [ ] Dans une note ouverte, presser la touche audio du deck : une entrée
      audio est ajoutée et s'enregistre aussitôt ; la touche devient
      « Arrêter » (⏹️ sur rouge), et la touche vidéo ne fait rien pendant ce
      temps. Presser « Arrêter » : l'enregistrement finit, l'entrée se lit,
      la touche redevient audio. Pareil avec la touche vidéo : la caméra
      s'ouvre en enregistrant, « Arrêter » sur le deck la finit et la vidéo
      arrive dans la note.
- [ ] Dans une note ouverte, presser la touche vidéo, puis aussitôt encore
      pendant que la caméra s'ouvre : la touche affiche « Arrêter » dès le
      premier appui, le second annule l'enregistrement, la caméra reste
      ouverte et la note n'a qu'une entrée vidéo. Pareil avec la touche
      audio pendant qu'Android demande le micro la première fois : une seule
      entrée audio, qui s'arrête dès qu'elle enregistre.
- [ ] Une note ouverte, passer à une autre application et presser la
      touche audio du deck, puis sa touche vidéo : rien ne s'enregistre, et
      le journal du Stream Deck indique « not started, app hidden ».
- [ ] Applications › Galerie avec 12 photos ou moins (MK.2) : le deck
      montre les miniatures et « Retour », « Préc. » et « Suiv. » noires.
      Avec plus de photos que de touches de miniature : « Suiv. » montre la
      page suivante, « Préc. » revient, et chacune est noire à la première
      et à la dernière page.
- [ ] Applications › Galerie avec des photos reçues (Galerie › ⋮ ›
      « Recevoir des photos par le réseau ») : les premières miniatures du
      deck sont les photos reçues, puis celles des notes ; une miniature
      ouvre la même photo sur le téléphone. Verrouillé, les miniatures
      restent neutres comme pour les photos des notes.
- [ ] Appliquer Musique dans Options › Stream Deck › Touches et pages : le
      deck se repeint en moins d'1 s ; lecture/pause montre l'état du
      lecteur ; une touche d'album montre sa pochette ; la même touche
      d'album pressée deux fois continue sans recommencer.
- [ ] Avec deux pages : la touche de page passe à la suivante et revient ;
      débrancher et rebrancher : le deck revient sur la même page.
- [ ] Touches et pages avec deux pages : les deux s'affichent l'une sous
      l'autre, chaque touche de l'éditeur ressemblant à celle du deck
      (icône, libellé, pochette, touche de page lisant « 1/2 »). Toucher
      le nom de la deuxième page : elle s'encadre et le deck l'affiche.
      Sur un Neo, le bandeau entre « Préc. » et « Suiv. » montre la chanson
      qui joue (sinon un exemple) et chaque point tactile brille de la
      couleur de sa lumière ; sur un Plus, l'écran et les quatre molettes
      s'affichent.
- [ ] Touches et pages, deck branché : « En direct » montre la page où
      est le deck et ses touches comme sur le deck (à l'endroit, aussi sur
      un Neo) ; presser une touche de page sur le deck, puis lancer une
      chanson : la vue en direct suit en moins d'une seconde (touches,
      bandeau ou LCD). Débrancher le deck : l'aperçu revient et « En
      direct » dit qu'aucun deck n'est branché. Le rebrancher : l'aperçu
      reste jusqu'à ce qu'on choisisse de nouveau « En direct ».
- [ ] Touches et pages, « En direct », deck branché : toucher à l'écran
      une touche lecture/pause : la musique joue ou s'arrête comme avec le
      deck, la touche s'enfonce et le téléphone vibre ; tenir une touche :
      elle agit une fois, comme une touche tenue sur le deck. Toucher une
      touche de page : le deck et la vue passent à la page suivante.
      Toucher la touche « Note » : une note s'ouvre ; Retour ramène à
      l'éditeur en « En direct ». Un défilement commencé sur une touche
      n'appuie sur rien.
- [ ] Neo, « En direct » : toucher « Suiv. » à l'écran : la piste
      suivante joue et la lumière droite clignote, comme avec le point
      tactile. Plus, « En direct » : glisser une molette de côté : le
      volume change d'un cran à la fois ; toucher la molette : le journal
      des événements montre « dialPressed: dial=… on screen » ; toucher
      l'écran tactile : lecture ou pause. TalkBack lit « Appuyer : » et l'action
      de la touche ; au clavier, Entrée appuie, Maj+Entrée maintient, les
      flèches tournent une molette.
- [ ] « En direct » par-dessus l'écran verrouillé, le téléphone verrouillé
      et le deck gardé allumé (le plugin exécute les touches) : toucher une
      touche à l'écran : elle ne s'enfonce pas, ne vibre pas, rien ne
      s'exécute, et la ligne d'état dit que le téléphone exécute les
      touches du deck ; déverrouillé, le toucher suivant appuie et la ligne
      s'efface.
- [ ] Touches et pages, deck branché : tenir une touche un tiers de
      seconde, elle se soulève (et le téléphone vibre brièvement) ; la
      glisser sur une autre touche : une barre marque où elle se pose et
      les touches sur son chemin glissent ; la déposer : le deck montre le
      nouvel ordre en moins d'1 s. Glisser une touche sur une page pleine :
      sa dernière touche passe à la page suivante (une page ajoutée au
      besoin). Une touche de page ne bouge jamais quand les autres
      glissent, et un dépôt sur elle est refusé. Près du bord du bas, les
      pages défilent seules ; un glissement commencé sur une touche fait
      quand même défiler. « Annuler » remet le deck comme avant.
      Déplacer une touche, puis renommer sa page avant que « Annuler »
      disparaisse : « Annuler » disparaît aussitôt, et le nom reste. Sur
      un XL, téléphone à la verticale, tenir une touche soulevée au bord
      droit de la grille d'une page : la grille défile jusqu'à ses
      dernières colonnes, et la touche s'y dépose.
- [ ] Touches et pages, page 1 en haut de l'écran : soulever une touche
      et la promener entre une autre touche et le nom de la page : la
      grille ne bouge jamais, et un doigt immobile garde sa marque. Le
      panneau d'une touche ouvert en page 1, une touche soulevée en page 2
      reste sous le doigt.
- [ ] Touches et pages : toucher une touche, « Déplacer… », « Vers le
      bas » : elle descend d'une ligne et reste choisie ; « Vers Page 2 »
      l'envoie dans la première case libre de la page 2 ; TalkBack lit
      chaque direction, celles du bord comme indisponibles. « Annuler »
      la remet, toujours choisie. Au clavier, tenir Alt et → sur la
      première touche d'une ligne : elle avance d'une case à chaque
      répétition jusqu'au bout de la ligne, sans jamais revenir, et reste
      choisie.
- [ ] (Neo, Plus, Mini) Appliquer Mixte : la page 1 ne porte que les
      touches de note, la page 2 la lecture et le volume, la page 3
      aléatoire et répéter devant les albums ; la touche de page de la
      page 3 ramène à la page 1. Sur les decks de 15 et de 32 touches
      (v1, v2, MK.2, XL, XL v2), une seule page : les notes, la lecture,
      puis aléatoire et répéter devant les albums, chacun sur sa rangée.
- [ ] Retirer la racine de l'album : sa touche montre un point
      d'interrogation et ne joue rien.
- [ ] Options › Mise en veille : sous « Empêcher la mise en veille », le
      groupe « Stream Deck pendant la veille du téléphone » réunit trois
      choix, « S'éteint », « Reste allumé, toutes ses touches actives » et
      « Reste allumé pour la musique », puis « Garder le téléphone éveillé
      tant qu'un deck est branché » et « Un appui sur le deck allume
      l'écran du téléphone », chaque explication disant ce qu'elle fait et
      ce qu'elle coûte en batterie ; Options › Stream Deck ne fait qu'y
      renvoyer. Choisir un « Reste allumé » coche « Garder le téléphone
      éveillé… », avec une ligne qui le dit ; décocher celle-ci remet le
      deck sur « S'éteint ».
- [ ] « S'éteint » choisi : passer à une
      autre application (bouton d'accueil, ou les applications récentes) :
      le deck reste allumé, ses touches marchent et leurs faces suivent le
      lecteur. Éteindre l'écran : le deck s'éteint. Le rallumer, à l'écran
      verrouillé ou dans l'autre application : le deck se rallume avec ses
      touches du moment.
- [ ] « S'éteint » choisi, « Garder le
      téléphone éveillé tant qu'un deck est branché » cochée : éteindre
      l'écran, le deck s'éteint. Presser Note : le deck se rallume avec ses
      touches et aucune note ne s'ouvre (le journal indique « deck lit, key
      not run ») ; presser une touche de page : la page tourne. Attendre
      30 s : le deck s'éteint de nouveau. Avec « Un appui sur le deck allume
      l'écran du téléphone » cochée aussi, l'appui sur le deck noir allume aussi l'écran
      et affiche l'application par-dessus l'écran verrouillé.
- [ ] « Reste allumé pour la musique » choisi, Musique appliquée, un album
      en cours : éteindre l'écran. Le deck reste allumé ; lecture/pause,
      suivante, précédente, volume, aléatoire, répéter et les touches
      d'album marchent et leurs faces suivent la file ; la touche de page
      tourne les pages. Note, la galerie et la bibliothèque montrent 🌙 et
      ne font rien (le journal indique « screen off, music only ») ; aucun
      appui n'allume l'écran, « Un appui sur le deck allume l'écran du
      téléphone » cochée ou non. Rallumer l'écran : les touches 🌙
      retrouvent leur face.
- [ ] « Reste allumé pour la musique », « Un appui sur le deck allume
      l'écran du téléphone » cochée, Musique appliquée : lancer un album,
      le mettre en pause du deck, éteindre l'écran, puis presser une autre
      touche d'album. L'album joue et l'écran reste éteint, l'application
      jamais affichée par-dessus l'écran verrouillé.
- [ ] « Reste allumé pour la musique », « Un appui sur le deck allume
      l'écran du téléphone » cochée : verrouiller le téléphone, débrancher
      le deck, le rebrancher. L'écran reste éteint, l'application jamais
      affichée par-dessus l'écran verrouillé. Choisir « Reste allumé,
      toutes ses touches actives » et recommencer : l'écran s'allume et
      affiche l'application par-dessus l'écran verrouillé.
- [ ] L'un ou l'autre choix « Reste allumé », l'application sans dispense
      d'optimisation de la batterie : Options › Mise en veille affiche un
      avertissement sous les choix et « Ouvrir le réglage de batterie ».
      Le bouton ouvre la liste du système ; y retirer l'application de
      l'optimisation, revenir : l'avertissement a disparu. « S'éteint » ne
      l'affiche jamais.
- [ ] « Reste allumé pour la musique », l'application dispensée, le deck
      branché et sans chargeur : mettre la musique en pause du deck et
      laisser le téléphone immobile, écran éteint, plus d'une heure (ou
      forcer le Doze profond par `adb shell dumpsys deviceidle
      force-idle`). Lecture/pause sur le deck relance toujours la musique,
      écran éteint.
- [ ] (Neo, Plus) « Reste allumé pour la musique », un album en cours,
      écran éteint : la bande du Neo et l'écran du Plus continuent de
      décompter le temps et suivent un changement de piste fait du deck.
- [ ] « Reste allumé pour la musique », l'application tout juste lancée,
      rien encore joué : éteindre l'écran, lancer un album du deck dans la
      minute, puis attendre plus de 2 minutes. Lecture/pause met en pause
      au premier appui, suivante et précédente changent de piste. Allumer
      l'écran et rester sur l'écran de verrouillage plus d'une minute : les
      touches de musique agissent toujours aussitôt. Déverrouiller : rien
      ne s'exécute de nouveau.
- [ ] « Reste allumé pour la musique », un album en cours : éteindre
      l'écran et attendre plus de 2 minutes. Lecture/pause, suivante,
      précédente, volume haut et bas, aléatoire et répéter sur le deck
      agissent aussitôt, écran éteint, et les touches lecture/pause,
      aléatoire et répéter changent de face ; logcat (étiquette
      `StreamDeckPlugin`) montre « native media press <action> » pour
      chacun. (Neo) La bande continue de décompter le temps chaque seconde,
      sur l'écran de verrouillage aussi, et suit un changement de piste
      fait du deck ; à la fin de l'album,
      elle devient noire. Déverrouiller : rien ne s'exécute de nouveau d'un
      coup, et les faces et la bande du deck correspondent au lecteur.
      Recommencer avec « Reste allumé, toutes ses touches actives ».
      Noter dans tasks/ la ligne que logcat montre 90 s après l'extinction
      de l'écran : « page alive » ou « page suspended ».
- [ ] (Neo) « Reste allumé pour la musique », le profil musique, un album
      en cours : éteindre l'écran et attendre plus de 2 minutes. La
      touche de page passe aussitôt à la seconde page, ses touches
      dessinées d'un coup ; logcat montre « native page press page_next:
      page 1 ». L'appuyer deux fois vite : le deck finit sur la page du
      dernier appui, sans clignotement. Sur une page qui porte des touches
      média (volume, aléatoire, répéter sur la première page du Neo),
      elles agissent aussitôt et changent de face. Sur la seconde page,
      appuyer sur une touche d'album autre que celle en cours : cet album
      démarre, l'écran restant éteint ; logcat montre « native album
      press: done ». Mettre en pause, puis appuyer de nouveau sur une
      touche d'album : il démarre aussi (par l'activité transparente, ou
      lié 1,5 s plus tard ; noter lequel dans tasks/). Déverrouiller sur
      la seconde page : le deck y reste, l'application ne revient pas à la
      première page, et les faces correspondent au lecteur. Recommencer
      avec « Reste allumé, toutes ses touches actives », puis sur un
      Stream Deck MK.2 ou XL avec une disposition de plusieurs pages
      (Options › Stream Deck › Touches et pages).
- [ ] « Reste allumé pour la musique », un album en cours, la galerie
      ouverte avec ses miniatures sur le deck : éteindre l'écran. La page
      d'accueil remplace aussitôt les miniatures, avant que les touches
      média ne montrent l'état du lecteur ; aucune miniature ne reste sur
      le deck.
- [ ] « Reste allumé, toutes ses touches actives », la page d'accueil sur
      le deck : débrancher le deck, ouvrir la galerie, rebrancher le deck,
      puis verrouiller le téléphone. Les faces de verrouillage de la
      galerie restent sur le deck, aucune touche d'accueil n'est dessinée
      par-dessus, et l'appui sur une ancienne touche média ne fait rien en
      natif.
- [ ] « Reste allumé, toutes ses touches actives », écran éteint depuis
      plus de 2 minutes : appuyer quelques fois sur une touche de note,
      puis déverrouiller. Rien ne s'exécute d'un coup
      au déverrouillage : le journal du Stream Deck montre « stale press
      dropped » pour chacun de ces appuis.
- [ ] (Plus) « Reste allumé, toutes ses touches actives », un album en
      cours, écran éteint depuis plus de 2 minutes : toucher deux fois
      l'écran et tourner une molette de quelques crans, puis déverrouiller.
      Ni lecture/pause ni le volume ne sautent au déverrouillage : le
      journal montre « stale touch dropped » et « stale turn dropped ».
- [ ] « Reste allumé pour la musique », Applications › Galerie ouverte,
      téléphone protégé par un NIP : éteindre l'écran. Le deck montre ses
      touches de musique, pas la galerie ; allumer l'écran sur l'écran de
      verrouillage : la galerie revient avec 🔒 et « Retour » seulement,
      aucune miniature, jusqu'au déverrouillage.
- [ ] « Reste allumé pour la musique », un enregistrement audio en cours
      dans une note ouverte : éteindre l'écran ; « Arrêter » sur le deck
      finit toujours l'enregistrement.
- [ ] Applications › Galerie avec plus de photos que de touches de
      miniature, puis passer à une autre application, écran allumé :
      « Suiv. » et « Préc. » y tournent aussi les pages du deck ; de retour
      dans ERPLibre, une miniature ouvre la photo qu'elle montre.
- [ ] Téléphone protégé par un NIP, Applications › Galerie ouverte,
      « Reste allumé, toutes ses touches actives » choisi : verrouiller le
      téléphone. Le deck ne montre que 🔒 et « Retour », aucune miniature ;
      « Suiv. » et les touches de miniature ne font rien. Allumer l'écran
      sur l'écran de verrouillage : toujours aucune miniature. Déverrouiller :
      les miniatures reviennent sur la page laissée. Les touches de musique
      jouent et mettent en pause tout du long ; dans une note ouverte, les
      touches audio et vidéo n'enregistrent rien téléphone verrouillé.
- [ ] « S'éteint » choisi, ERPLibre derrière
      une autre application : verrouiller le téléphone 30 minutes, puis
      déverrouiller dans l'autre application sans ouvrir ERPLibre. Le deck
      se rallume et ses touches répondent (un deck devenu muet pendant la
      veille redémarre une fois, touches noires un instant, puis
      repeintes).
- [ ] Téléphone verrouillé, « Reste allumé, toutes ses touches actives »
      choisi, Musique appliquée sur deux pages : la touche de page montre la
      page suivante sur le deck ; lecture/pause, aléatoire, répéter et le
      cadre de l'album qui joue suivent la file à mesure qu'elle avance.
- [ ] Téléphone verrouillé, « Reste allumé, toutes ses touches actives »
      choisi, lecteur arrêté : presser une
      touche d'album, une fois l'écran de verrouillage allumé, une fois
      l'écran éteint, sous chaque choix de « Tags média, téléphone
      verrouillé ». Avec « Jouer sans déverrouiller », l'album joue
      téléphone verrouillé. Avec « Demander le déverrouillage », l'invite
      de déverrouillage d'Android vient d'abord et l'album joue une fois le
      téléphone déverrouillé. Sinon, l'avis « La lecture n'a pas pu
      reprendre » s'affiche ; jamais d'échec muet. Noter dans tasks/
      lequel, selon le choix et l'état de l'écran.
- [ ] (Neo, Plus) Lancer un album : la bande du Neo montre le titre,
      l'album, « Piste n sur N » et le temps restant décompté chaque
      seconde ; l'écran LCD du Plus montre la même chose avec la pochette.
      Pause : ⏸ devant le temps, qui s'arrête. Arrêt en fin d'album : la
      bande du Neo devient noire, l'écran du Plus retrouve son propre texte.
      Rien ne joue : aucun des deux écrans ne change.
- [ ] (Plus seulement) Un album en cours, un toucher bref de l'écran LCD
      le met en pause, un autre le relance ; tourner une molette monte ou
      baisse le volume.
- [ ] (Plus seulement) Tourner chaque molette de ±5 crans — événements
      `dialRotated` avec le bon signe.
- [ ] (Plus seulement) Presser chaque molette — événements `dialPressed`
      true/false.
- [ ] (Plus seulement) Toucher, appui long et glissement sur le LCD —
      événements `lcdTouched` avec type et coordonnées.
- [ ] (Neo seulement) Toucher une fois chaque point capacitif : le journal
      montre une ligne `neoTouched` par toucher, `index=0` pour le point de
      gauche et `index=1` pour celui de droite.
- [ ] (Neo seulement) Un album lancé à sa deuxième piste : le point tactile
      gauche joue la piste précédente, le droit la suivante, sur chaque
      page du deck, avec « Reste allumé pour la musique » écran éteint
      aussi. Applications › Galerie ouverte, écran allumé, ils ne font
      rien. Rien en file : ils ne font rien.
- [ ] (Neo seulement) « Reste allumé pour la musique », un album lancé à
      sa deuxième piste : éteindre l'écran et attendre plus de 2 minutes.
      Le point tactile gauche joue la piste précédente, le droit la
      suivante, aussitôt, écran éteint et sur l'écran de verrouillage ;
      logcat (étiquette `StreamDeckPlugin`) montre « native media press
      media_previous » ou « media_next » pour chaque toucher. Passer à la
      page 2 avec la touche de page, écran toujours éteint : les points
      tactiles changent de piste de la même façon et le deck reste sur la
      page 2. Déverrouiller : aucun changement de piste ne se rejoue, le
      deck toujours sur la page 2.
- [ ] (Neo seulement) Options › Stream Deck › « Points lumineux du Neo »,
      par défaut : un album lancé à sa première piste, seul le point de
      droite luit, dans le rose des touches de musique ; à la dernière
      piste, seul celui de gauche. Toucher un point, ou « Préc. »/« Suiv. »
      sur le deck, fait clignoter son côté en blanc pur à pleine luminosité
      environ un tiers de seconde. Chaque choix de la page se voit aussitôt
      sur le deck : « Éteints », « Toujours allumés en veilleuse »,
      « Blanc », le clignotement décoché, la luminosité à 10 % (la
      veilleuse plus faible, l'éclair toujours en blanc pur à pleine
      luminosité). Décochée, les deux points restent éteints et changent
      quand même de piste.
- [ ] (Neo seulement) « S'éteint », écran éteint : les deux points
      s'éteignent avec le deck et reviennent avec lui. « Reste allumé,
      toutes ses touches actives », écran éteint : ils restent allumés.
      Débrancher puis rebrancher le Neo : les deux points se rallument
      comme avant. Fermer l'appli depuis les applis récentes : les deux
      points s'éteignent.
- [ ] (Neo seulement) « Avec la musique » sur « Couleurs selon les
      fréquences » (par défaut), une chanson aux graves marqués en cours :
      les deux points changent de couleur avec la chanson, rouge-orangé sur
      les graves, plus verts sur les voix, plus bleus sur les cymbales, plus
      vifs quand elle est forte ; une chanson menée par ses graves et une
      menée par ses cymbales montrent des couleurs nettement différentes,
      pas le même vert. Au rythme de ce qu'on entend (ni avance ni retard
      visibles). Glisser la barre de lecture, ou passer à la suivante depuis
      la notification : les couleurs suivent de nouveau en moins d'une
      seconde. Pause : en moins d'une seconde, les points reviennent à
      leur veilleuse. « Graves à gauche, aigus à droite » : le point gauche
      s'allume en orange sur les graves et la grosse caisse, le droit en
      bleu sur les cymbales et les voix, chacun à son rythme, tous deux
      allumés presque toute la chanson. « Un éclair à
      chaque battement » et « Intensité seulement » se voient chacun
      aussitôt ; une sensibilité à 90 % éclaire davantage une chanson douce
      qu'à 10 %. Un toucher fait quand même clignoter son côté par-dessus
      la musique. Android ne demande jamais le microphone.
- [ ] (Neo seulement) « Décalage lumière / son » (150 ms par défaut), une
      chanson au battement marqué en cours : le baisser par pas de 25 ms
      tant que la lumière arrive après la grosse caisse, le monter tant
      qu'elle arrive avant, jusqu'à ce que lumière et son coïncident ; à
      0 ms la lumière devance ou coïncide, à 400 ms elle traîne nettement.
      Noter dans tasks/ le téléphone et la valeur retenue.
- [ ] (Neo seulement) Batterie : « Pas avec la musique », ou les lumières
      décochées, lire un album 30 minutes écran éteint avec « Reste
      allumé, toutes ses touches actives » ; puis la même chose avec
      « Couleurs selon les fréquences ». Noter dans tasks/ la baisse de
      batterie de chaque essai : la musique ne devrait coûter que quelques
      pour cent de plus.
- [ ] (Neo seulement) Options › Mise en veille montre un quatrième choix,
      « Reste allumé pour la musique, avec les lumières du Neo », dont le ⚙
      ouvre les réglages des lumières (Retour revient à Options › Mise en
      veille). Le choisir, un album en cours, verrouiller le téléphone :
      l'écran reste éteint, les touches se comportent comme avec « Reste
      allumé pour la musique » (🌙 sur les touches de notes et de galerie),
      et les deux points tactiles gardent leurs lumières : elles suivent la
      musique, un toucher change de piste et clignote, et celui de droite
      s'éteint à la dernière piste de l'album une fois en pause. Rechoisir
      « Reste allumé pour la musique » : écran éteint, les lumières
      s'éteignent, les points tactiles changent quand même de piste.
- [ ] (Neo seulement) « Reste allumé pour la musique, avec les lumières
      du Neo », Applications › Galerie ouverte, un album en cours :
      verrouiller le téléphone et attendre plus de 2 minutes. Le deck
      montre ses touches de musique ; lecture/pause, les touches de piste et
      les deux points tactiles marchent aussitôt, les lumières suivent et
      clignotent, et rien ne rejoue au déverrouillage.
- [ ] (Neo seulement) « Reste allumé pour la musique, avec les lumières du
      Neo », les lumières par défaut, un album de trois pistes lancé à la
      première : verrouiller le téléphone et attendre plus de 2 minutes,
      écran éteint. Toucher deux fois le point droit : chaque toucher
      change de piste et fait clignoter le côté droit aussitôt ; à la
      deuxième piste les deux points sont en veilleuse, à la dernière
      seulement le gauche. Toucher le point gauche : il clignote, et les
      deux reprennent la veilleuse. Une chanson aux basses marquées : les
      couleurs la suivent toujours. Passer à la page 2 avec la touche de
      page, puis revenir : la veilleuse reste la même. Décocher l'éclair
      dans les réglages des lumières et recommencer : aucun éclair.
      Déverrouiller : la veilleuse correspond à la file.
- [ ] `reset` efface toutes les images.
- [ ] Débrancher le deck — `deckDisconnected` se déclenche en ~500 ms.
- [ ] Rebrancher — `deckConnected` se déclenche ; le `deckId` (numéro de série)
      est le même qu'avant.
- [ ] Rebrancher le téléphone **verrouillé**, attendre, déverrouiller, accepter
      le dialogue : le deck s'allume en moins d'une seconde. Laisser d'abord le
      dialogue plus de 30 s : le journal nomme le bouton de demande de
      permission, et accepter ensuite allume quand même le deck.
- [ ] Rebrancher l'application en **arrière-plan**, accepter le dialogue :
      l'application revient au premier plan et le deck s'allume.
- [ ] Rebrancher, cocher « toujours ouvrir » dans le dialogue, accepter ;
      rebrancher encore : aucun dialogue, le deck s'allume seul.
- [ ] Rebrancher l'application au premier plan, annuler le dialogue : aucun
      second dialogue, à ce retour ni aux suivants ; en 1 s environ le journal
      nomme le bouton de demande de permission, qui affiche un dialogue et
      allume le deck une fois la permission accordée.
- [ ] Écran partagé, l'application dans un volet : rebrancher, puis toucher
      le volet de l'application pendant que le dialogue s'affiche dans
      l'autre : aucune ligne au journal avant 30 s ; accepter le dialogue :
      le deck s'allume.
- [ ] Deux decks, « Reste allumé, toutes ses touches actives » choisi et « Un appui sur
      le deck allume l'écran du téléphone » activés : l'un ouvert, verrouiller le
      téléphone, brancher l'autre, appuyer sur une touche du premier :
      l'application s'affiche sur l'écran verrouillé ; aucune ligne au
      journal pour le second avant 30 s.

import { onMounted, onWillDestroy, useState, xml } from "@odoo/owl";

import { Capacitor } from "@capacitor/core";
import { Dialog } from "@capacitor/dialog";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { VoiceRecorder } from "capacitor-voice-recorder";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { ErrorMessages } from "../../../constants/errorMessages";
import { Events } from "../../../constants/events";
import { TranslationModelMissingError } from "../../../services/translationService";
import { deckRecordingMayStart, takeAutoRecord } from "../../../services/note/autoRecord";

import PlayIcon from "../../../assets/icon/play.svg";
import RecordIcon from "../../../assets/icon/mic.svg";
import StopIcon from "../../../assets/icon/stop.svg";

export class NoteEntryAudioComponent extends EnhancedComponent {
    // Module-level constants exposed to the static template so the xml`...`
    // literal stays interpolation-free and AOT-precompilable.
    stopIcon = StopIcon;
    recordIcon = RecordIcon;
    playIcon = PlayIcon;

	static template = xml`
		<div class="note-entry__wrapper">
			<div class="note-entry--audio__controls" role="group" t-att-aria-label="t('aria.audio_controls')">
				<button
					type="button"
					class="note-entry--audio__control note-entry--audio__stop-recording"
					t-if="!state.isPlaying and state.isRecording"
					t-att-aria-label="t('aria.stop_recording')"
					t-on-click.stop.prevent="stopRecording"
				>
					<img t-att-src="stopIcon" alt="" aria-hidden="true" />
				</button>
				<button
					type="button"
					class="note-entry--audio__control note-entry--audio__stop-playback"
					t-if="state.isPlaying and !state.isRecording"
					t-att-aria-label="t('aria.stop_playback')"
					t-on-click.stop.prevent="stopPlayback"
				>
					<img t-att-src="stopIcon" alt="" aria-hidden="true" />
				</button>
				<button
					type="button"
					class="note-entry--audio__control note-entry--audio__record"
					t-if="!state.isPlaying and !state.isRecording and props.params.path === ''"
					t-att-aria-label="t('aria.start_recording')"
					t-on-click.stop.prevent="startRecording"
				>
					<img t-att-src="recordIcon" alt="" aria-hidden="true" />
				</button>
				<button
					type="button"
					class="note-entry--audio__control note-entry--audio__play"
					t-if="!state.isPlaying and !state.isRecording and props.params.path !== ''"
					t-att-aria-label="t('aria.play_recording')"
					t-on-click.stop.prevent="playAudio"
				>
					<img t-att-src="playIcon" alt="" aria-hidden="true" />
				</button>
				<button
					type="button"
					class="note-entry--audio__transcribe"
					t-if="props.params.path !== '' and !state.isRecording and !state.isPlaying and state.transcriptionEnabled"
					t-att-disabled="state.isTranscribing"
					t-att-aria-busy="state.isTranscribing ? 'true' : 'false'"
					t-att-aria-label="state.isTranscribing ? t('aria.transcribing') : t('aria.transcribe_recording')"
					t-on-click.stop.prevent="transcribeAudio"
				>
					<t t-if="state.isTranscribing">
						<t t-if="state.transcriptionPercent > 0">
							<t t-esc="state.transcriptionPercent"/>%
						</t>
						<t t-else="">…</t>
					</t>
					<t t-else="">T</t>
				</button>
				<button
					type="button"
					class="note-entry--audio__processes-link"
					t-if="state.isTranscribing or props.params.transcription"
					t-att-aria-label="t('aria.view_processes')"
					t-on-click.stop.prevent="goToProcesses"
				>↗</button>
			</div>
			<div t-if="props.params.transcription" class="note-entry--audio__transcription">
				<p class="note-entry--audio__transcription-text" t-esc="props.params.transcription"/>
				<div class="note-entry--audio__transcription-actions">
					<button
						type="button"
						class="note-entry--audio__add-text"
						t-att-aria-label="t('button.add_text_entry')"
						t-on-click.stop.prevent="addTextEntry"
						t-esc="t('button.add_text_entry_short')"
					/>
					<button
						type="button"
						class="note-entry--audio__translate-btn"
						t-if="state.translateReady.en"
						t-att-disabled="state.isTranslating"
						t-att-aria-busy="state.translatingTarget === 'en' ? 'true' : 'false'"
						t-att-aria-label="t('button.translate_fr_en')"
						t-on-click.stop.prevent="() => this.translateTranscription('fr', 'en')"
					>
						<t t-if="state.translatingTarget === 'en'">…</t>
						<t t-else="">FR→EN</t>
					</button>
					<button
						type="button"
						class="note-entry--audio__translate-btn"
						t-if="state.translateReady.fr"
						t-att-disabled="state.isTranslating"
						t-att-aria-busy="state.translatingTarget === 'fr' ? 'true' : 'false'"
						t-att-aria-label="t('button.translate_en_fr')"
						t-on-click.stop.prevent="() => this.translateTranscription('en', 'fr')"
					>
						<t t-if="state.translatingTarget === 'fr'">…</t>
						<t t-else="">EN→FR</t>
					</button>
				</div>
				<div t-if="props.params.transcriptionTranslation" class="note-entry--audio__translation">
					<span class="note-entry--audio__translation-lang"
					      t-esc="props.params.transcriptionTranslationLang ? props.params.transcriptionTranslationLang.toUpperCase() : ''"/>
					<p class="note-entry--audio__translation-text" t-esc="props.params.transcriptionTranslation"/>
				</div>
			</div>
		</div>
	`;

	/** The Stream Deck asked this entry to record, and the recording does not run yet. */
	private autoStarting = false;
	/** The deck's stop came while the recording started: it ends as soon as it runs. */
	private stopAsked = false;
	/** The entry left the note: a start under way stops at its next step, and a recorder that starts anyway is stopped at once. */
	private destroyed = false;

	setup() {
		this.state = useState({
			isRecording:           false,
			isPlaying:             false,
			audioRef:              undefined,
			isTranscribing:        false,
			transcriptionPercent:  0,
			transcriptionEnabled:  false,
			isTranslating:         false,
			translatingTarget:     null as "fr" | "en" | null,
			translateReady:        { en: false, fr: false },
		});

		let _unsubProgress: (() => void) | null = null;
		let _unsubDone: (() => void) | null = null;

		const stopTranscribingUI = () => {
			this.state.isTranscribing = false;
			this.state.transcriptionPercent = 0;
		};

		// Non-blocking check: the button stays hidden until it resolves.
		this.loadTranscriptionEnabled();

		onMounted(() => {
			const path = this.props.params?.path;
			if (path && this.transcriptionService.isTranscribing(path)) {
				// Reconnect to an in-progress transcription that survived navigation.
				this.state.isTranscribing = true;
				this.state.transcriptionPercent =
					this.transcriptionService.getTranscriptionProgress(path);

				_unsubProgress = this.transcriptionService.subscribeTranscriptionProgress(
					path,
					(percent) => { this.state.transcriptionPercent = percent; }
				);
				_unsubDone = this.transcriptionService.subscribeTranscription(
					path, stopTranscribingUI
				);
			}
		});

		onMounted(() => this.loadTranslateReady());

		// The Stream Deck's audio key: an entry it added records at once, and its stop key ends the recording
		const onDeckStop = (e: Event) => { void this.onDeckStop(e); };
		onMounted(() => {
			this.eventBus.addEventListener(Events.STREAMDECK_STOP_RECORDING, onDeckStop);
			void this.startIfAsked();
		});

		onWillDestroy(() => {
			if (_unsubProgress) _unsubProgress();
			if (_unsubDone)     _unsubDone();
			this.eventBus.removeEventListener(Events.STREAMDECK_STOP_RECORDING, onDeckStop);
			void this.teardownRecording();
		});
	}

	private onCanPlayThrough() {
		this.state.isPlaying = true;

		this.state.audioRef.play();
		this.state.audioRef.removeEventListener("canplaythrough", this.onCanPlayThrough.bind(this));
	}

	private onEnded() {
		this.state.isPlaying = false;

		this.state.audioRef.removeEventListener("ended", this.onEnded.bind(this));
	}

	/**
	 * Starts the recorder after the device and permission checks. The
	 * entry leaving the note (destroyed) ends the start at the next step;
	 * a recorder that started meanwhile is stopped at once, its file kept.
	 * Asked by the Stream Deck (fromDeck), the recorder starts only while
	 * deckRecordingMayStart holds, read right before it starts.
	 */
	async startRecording(fromDeck = false) {
		const canVoiceRecord = await VoiceRecorder.canDeviceVoiceRecord();
		if (this.destroyed) return;

		if (!canVoiceRecord.value) {
			Dialog.alert({ message: ErrorMessages.VOICE_RECORDING_INCOMPATIBLE });
			return;
		}

		const hasPermission = await VoiceRecorder.hasAudioRecordingPermission();
		if (this.destroyed) return;

		if (!hasPermission.value) {
			const requestPermissions = await VoiceRecorder.requestAudioRecordingPermission();
			if (this.destroyed) return;

			if (!requestPermissions.value) {
				Dialog.alert({ message: ErrorMessages.VOICE_RECORDING_PERMISSIONS });
				return;
			}
		}

		if (fromDeck && !deckRecordingMayStart()) return;

		const recording = await VoiceRecorder.startRecording({
			directory: Directory.Data
		});

		if (!recording.value) {
			Dialog.alert({ message: ErrorMessages.VOICE_RECORDING_GENERIC });
			return;
		}

		this.state.isRecording = true;
		if (this.destroyed) {
			await this.stopRecording();
			return;
		}
		this.announceRecording(true);
	}

	/**
	 * Starts recording when the Stream Deck asked it for this entry
	 * (takeAutoRecord). The deck's key is a stop key from the request on,
	 * the permission checks and the recorder's start included, so a second
	 * press stops instead of adding an entry. A start that fails or throws
	 * gives the key back; a deck stop or an unmount during the start ends
	 * the recording as soon as it runs. Nothing starts while
	 * deckRecordingMayStart does not hold, read here and again right
	 * before the recorder starts.
	 */
	async startIfAsked() {
		if (!takeAutoRecord(this.props.id)) return;
		if (!deckRecordingMayStart()) return;
		this.autoStarting = true;
		this.announceRecording(true);
		try {
			await this.startRecording(true);
		} catch (e) {
			console.warn("[audio] deck recording start:", e);
		} finally {
			this.autoStarting = false;
		}
		if (!this.state.isRecording) {
			this.announceRecording(false);
			return;
		}
		if (this.stopAsked) await this.stopRecording();
	}

	/**
	 * The entry leaves the note: a recording under way stops, its file
	 * kept, and the deck's key is given back once the recorder stopped; a
	 * start under way stops at its next step (startRecording).
	 */
	async teardownRecording() {
		this.destroyed = true;
		if (this.state.isRecording) await this.stopRecording();
	}

	/** STREAMDECK_STOP_RECORDING: an audio stop ends this entry's recording,
	 *  at once when it records, as soon as it runs while it starts. */
	async onDeckStop(e: Event) {
		const kind = (e as CustomEvent<{ kind?: unknown } | undefined>).detail?.kind;
		if (kind !== "audio") return;
		if (this.state.isRecording) await this.stopRecording();
		else if (this.autoStarting) this.stopAsked = true;
	}

	/** Tells the Stream Deck an audio recording runs or ended (NOTE_RECORDING). */
	private announceRecording(active: boolean) {
		this.eventBus.trigger(Events.NOTE_RECORDING, { kind: "audio", active });
	}

	/** Stops the recorder and hands its file to the note; the deck's key is given back once the recorder stopped. */
	async stopRecording() {
		this.state.isRecording = false;

		let recording;
		try {
			recording = await VoiceRecorder.stopRecording();
		} finally {
			this.announceRecording(false);
		}

		if (recording.value.path) {
			this.eventBus.trigger(Events.SET_AUDIO_RECORDING, {
				entryId: this.props.id,
				path: recording.value.path
			});
		}
	}

	stopPlayback() {
		if (!this.state.audioRef) {
			return;
		}

		this.state.audioRef.pause();
		this.state.isPlaying = false;
	}

	goToProcesses() {
		this.navigate("/options/processes");
	}

	async transcribeAudio() {
		const path = this.props.params.path;
		if (!path || this.state.isTranscribing) return;

		// Extract noteId from the current URL (/note/:id) for the process log.
		const noteId = window.location.pathname.match(/^\/note\/(.+)/)?.[1];

		this.state.isTranscribing = true;
		this.state.transcriptionPercent = 0;

		const unsubProgress = this.transcriptionService.subscribeTranscriptionProgress(
			path,
			(percent) => { this.state.transcriptionPercent = percent; }
		);

		try {
			// Given the entry id, the service fires SET_ENTRY_TRANSCRIPTION on
			// success, whether or not this component is still mounted: the
			// note screen's listener stores the text while the note is open,
			// the app's boot listener once it is closed.
			await this.transcriptionService.transcribe(
				path, "fr", noteId, this.props.id,
			);
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			Dialog.alert({ message: this.t("error.transcription_failed", { error: msg }) });
		} finally {
			unsubProgress();
			this.state.isTranscribing = false;
			this.state.transcriptionPercent = 0;
		}
	}

	addTextEntry() {
		const text = this.props.params?.transcription;
		if (!text) return;
		this.eventBus.trigger(Events.ADD_TRANSCRIPTION_TEXT, {
			afterEntryId: this.props.id,
			text,
		});
	}

	/**
	 * Shows the transcribe button when transcription is enabled, the app runs on
	 * the device, and a backend is ready (Groq with a key, or the selected
	 * local model downloaded). Any failure of the check leaves it hidden.
	 */
	async loadTranscriptionEnabled(): Promise<void> {
		try {
			this.state.transcriptionEnabled = Capacitor.isNativePlatform()
				&& await this.transcriptionService.isEnabled()
				&& await this.transcriptionService.isReady();
		} catch {
			this.state.transcriptionEnabled = false;
		}
	}

	/**
	 * Which translate buttons to show: en for the fr-en direction, fr for
	 * en-fr, each true only when TranslationService.isReady says that
	 * direction can answer. A failed check hides both.
	 */
	async loadTranslateReady(): Promise<void> {
		try {
			const [en, fr] = await Promise.all([
				this.translationService.isReady("fr-en"),
				this.translationService.isReady("en-fr"),
			]);
			this.state.translateReady = { en, fr };
		} catch {
			this.state.translateReady = { en: false, fr: false };
		}
	}

	async translateTranscription(source: "fr" | "en", target: "fr" | "en") {
		const text = this.props.params?.transcription;
		if (!text?.trim() || this.state.isTranslating) return;

		this.state.isTranslating     = true;
		this.state.translatingTarget = target;
		try {
			const translation = await this.translationService.translate(text, source, target);
			this.eventBus.trigger(Events.SET_ENTRY_TRANSLATION, {
				entryId: this.props.id,
				translation,
				targetLang: target,
				field: "transcription",
			});
		} catch (e: unknown) {
			// A missing model has its own message, which says what to do.
			const msg = e instanceof Error ? e.message : String(e);
			await Dialog.alert({
				message: e instanceof TranslationModelMissingError
					? msg
					: this.t("error.translation_failed", { error: msg }),
			});
		} finally {
			this.state.isTranslating     = false;
			this.state.translatingTarget = null;
		}
	}

	/**
	 * Voir la {@link https://www.npmjs.com/package/capacitor-voice-recorder | documentation NPM}
	 */
	private async getBlobURL(path: string) {
		const directory = Directory.Data;

		if (Capacitor.getPlatform() === "web") {
			const { data } = await Filesystem.readFile({ directory, path });

			if (!(data instanceof Blob)) {
				// TODO ERROR MESSAGE
				return;
			}

			return URL.createObjectURL(data);
		}

		const { uri } = await Filesystem.getUri({ directory, path });
		return Capacitor.convertFileSrc(uri);
	}

	/**
	 * Voir la {@link https://www.npmjs.com/package/capacitor-voice-recorder | documentation NPM}
	 */
	private async playAudio() {
		const path = this.props.params.path;

		if (!path) {
			// TODO ERROR MESSAGE
			return;
		}

		const url = await this.getBlobURL(path);

		if (!url) {
			// TODO ERROR MESSAGE
			return;
		}

		this.state.audioRef = new Audio(url);

		this.state.audioRef.addEventListener("canplaythrough", this.onCanPlayThrough.bind(this));
		this.state.audioRef.addEventListener("ended", this.onEnded.bind(this));

		this.state.audioRef.onended = function () {
			URL.revokeObjectURL(url);
		}

		this.state.audioRef.play();
	}
}

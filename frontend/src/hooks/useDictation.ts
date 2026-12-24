import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** What is used of the browser's speech recognition, which TypeScript doesn't know. */
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: RecognitionResults) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

interface RecognitionResults {
  /** All of the session. Each has the best guess first, or none. */
  results: ArrayLike<{ isFinal: boolean; 0?: { transcript: string } }>;
}

type RecognitionClass = new () => Recognition;

const recognition = (): RecognitionClass | undefined => {
  const { SpeechRecognition, webkitSpeechRecognition } = window as {
    SpeechRecognition?: RecognitionClass;
    webkitSpeechRecognition?: RecognitionClass;
  };
  return SpeechRecognition ?? webkitSpeechRecognition;
};

/** Why it stopped, if the user should know. Silence and `abort` just end it. */
const ERRORS: Record<string, string> = {
  'not-allowed': 'Dictation isn’t allowed to use the microphone',
  'service-not-allowed': 'The browser doesn’t allow dictation here',
  'audio-capture': 'Dictation found no microphone',
  network: 'Dictation can’t reach the browser’s speech service',
  'language-not-supported': 'The browser can’t dictate in English',
};

export interface Dictation {
  /** The browser can. */
  supported: boolean;
  listening: boolean;
  /** What it hears, until it is sure and `onText` gets it. */
  interim: string;
  /** Starts, or stops once the last words are in. While it waits for those, stops at once. */
  toggle: () => void;
  /** Stops at once, without the last words. */
  abort: () => void;
}

/** Dictation in the page's language, over the browser's speech recognition. */
export function useDictation({
  onText,
  onError,
}: {
  onText: (text: string) => void;
  onError: (message: string) => void;
}): Dictation {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  /** Results of any other are late, and ignored. */
  const session = useRef<Recognition>(null);
  const stopping = useRef(false);
  const latest = useRef({ onText, onError });
  useLayoutEffect(() => {
    latest.current = { onText, onError };
  });

  const end = useCallback(() => {
    session.current = null;
    setListening(false);
    setInterim('');
  }, []);

  const abort = useCallback(() => {
    const own = session.current;
    if (!own) return;
    end();
    own.abort();
  }, [end]);
  useEffect(() => abort, [abort]);

  const toggle = useCallback(() => {
    if (session.current) {
      if (stopping.current) return abort();
      stopping.current = true;
      return session.current.stop();
    }
    const Recognition = recognition();
    if (!Recognition) return;
    const own = new Recognition();
    own.continuous = true;
    own.interimResults = true;
    /** The indexes of results in the text, as a final one can come again, even changed. */
    const typed = new Set<number>();
    own.onresult = ({ results }) => {
      if (session.current !== own) return;
      let unsure = '';
      Array.from(results).forEach((result, i) => {
        const transcript = result[0]?.transcript ?? '';
        if (typed.has(i)) return;
        if (!result.isFinal) unsure += transcript;
        else if (transcript.trim()) {
          typed.add(i);
          latest.current.onText(transcript);
        }
      });
      setInterim(unsure.trim());
    };
    own.onerror = ({ error }) => {
      if (session.current === own && ERRORS[error]) latest.current.onError(ERRORS[error]);
    };
    own.onend = () => {
      if (session.current === own) end();
    };
    session.current = own;
    stopping.current = false;
    setListening(true);
    try {
      own.start();
    } catch {
      end();
      latest.current.onError('The browser couldn’t start dictation');
    }
  }, [end, abort]);

  return { supported: !!recognition(), listening, interim, toggle, abort };
}

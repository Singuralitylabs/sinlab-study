/** Max length for review_notes.memo (issue #309). API returns 400 instead of truncating. */
export const REVIEW_NOTE_MEMO_MAX_LENGTH = 500;

/** localStorage key remembering that the learner folded the review-list guide card. */
export const REVIEW_LIST_GUIDE_STORAGE_KEY = "sinlab:review-list-guide";

/** learner_notes caps (#607). Same values as the CHECK constraints in the migration. */
export const LEARNER_NOTE_TITLE_MAX_LENGTH = 80;
export const LEARNER_NOTE_BODY_MAX_LENGTH = 2000;
/** Keeps the list readable; the API answers 409 past it. */
export const LEARNER_NOTES_MAX_PER_USER = 300;

/** Window event asking the content page's 「自分のメモ」 section to open its add dialog. */
export const LEARNER_NOTE_OPEN_EVENT = "sinlab:learner-note-open";

import { createContext } from 'react';

/** Whether the chat around the pull request cards is on screen; the cards of a hidden one do not ask for news. */
export const PullRequestCardsActive = createContext(true);

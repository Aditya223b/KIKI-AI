// Shapes a users row for the frontend, adding the onboarding step and speech codes.
import { langCode, pairKey } from './languages.js';

// First-time flow: name → language → goal → level → calltime → ready.
// (Users from before this flow existed have no onboarding_step: derive it as before.)
export function onboardingStep(user) {
  if (user.onboarded) return 'ready';
  if (user.onboarding_step) return user.onboarding_step;
  if (!user.target_lang) return 'language';
  if (!user.goal) return 'goal';
  return 'ready';
}

export function publicUser(user) {
  if (!user) return null;
  return {
    ...user,
    onboarded: Boolean(user.onboarded),
    step: onboardingStep(user),
    pair: user.mentor_step === 6 ? ({Hindi:'hi-en',English:'en-en',Tamil:'ta-en',Telugu:'te-en',Other:'other-en'}[user.comfort_language]) : pairKey(user.mother_tongue, user.target_lang),
    motherCode: langCode(user.mother_tongue),
    targetCode: langCode(user.target_lang),
  };
}

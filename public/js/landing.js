document.documentElement.classList.add('js');

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const reveals = document.querySelectorAll('.reveal');
const steps = document.querySelectorAll('.story-step');
const stickyImages = document.querySelectorAll('.sticky-img');

function activateStep(stepName) {
  for (const s of steps) s.classList.toggle('is-active', s.dataset.step === stepName);
  for (const img of stickyImages) img.classList.toggle('is-active', img.dataset.step === stepName);
}

if (reduceMotion || !('IntersectionObserver' in window)) {
  for (const el of reveals) el.classList.add('is-visible');
} else {
  const revealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          revealObserver.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.12 },
  );
  for (const el of reveals) revealObserver.observe(el);

  const stepObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) activateStep(entry.target.dataset.step);
      }
    },
    { rootMargin: '-35% 0px -45% 0px', threshold: 0.05 },
  );
  for (const step of steps) stepObserver.observe(step);
}

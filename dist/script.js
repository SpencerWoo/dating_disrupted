const personA = document.querySelector('#person-a');
const personB = document.querySelector('#person-b');
const result = document.querySelector('#rule-result');

function showDecision() {
  const canProceed = Number(personA.value) > 0 && Number(personB.value) > 0;
  result.classList.toggle('stopped', !canProceed);
  result.querySelector('.result-symbol').textContent = canProceed ? '↗' : '—';
  result.querySelector('strong').textContent = canProceed
    ? 'There’s room to explore.'
    : 'The pairing stops here.';
  result.querySelector('p').textContent = canProceed
    ? 'Both are at least open. Reveal photos at stage one; unlock conversation at stage two.'
    : 'One “Not interested” is enough. The other person’s enthusiasm never overrides it.';
}

personA.addEventListener('change', showDecision);
personB.addEventListener('change', showDecision);
showDecision();

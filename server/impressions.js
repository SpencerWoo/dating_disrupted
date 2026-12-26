const traits = [
  'Warm', 'Funny', 'Charming', 'Intelligent', 'Curious', 'Thoughtful',
  'Good listener', 'Easy to talk to',
];
const minimumPartners = 3;
const met = report => report?.self?.attendance === 'met' && report?.other?.attendance === 'met';

export function validateImpressions(body, fail) {
  // A change to either attendance answer can hide previously filled fields.
  if (!met(body)) return {enjoyment:null, traits:[]};
  const enjoyment = body.enjoyment === '' ? null : body.enjoyment ?? null;
  const selected = body.traits === undefined ? [] : body.traits;
  if (![null,'Yes','No','Prefer not to answer'].includes(enjoyment)) {
    fail(400, 'Choose a valid enjoyment answer.');
  }
  if (!Array.isArray(selected) || selected.length > traits.length ||
      !selected.every(value => traits.includes(value)) || new Set(selected).size !== selected.length) {
    fail(400, 'Choose each trait at most once from the list.');
  }
  return {enjoyment, traits:[...selected]};
}

// The public percentage counts on-time arrivals. Private reliability Elo
// continues to distinguish degrees of lateness and severity of incidents.
function onTime(self, observed) {
  if (!self || !observed || self.attendance !== observed.attendance) return null;
  switch (self.attendance) {
    case 'met':
      if (self.punctuality !== observed.punctuality) return null;
      if (self.punctuality === 'on-time') return true;
      return ['under-15','15-30','over-30'].includes(self.punctuality) ? false : null;
    case 'cancelled':
      return self.cancellation === 'day-of' && observed.cancellation === 'day-of' ? false : null;
    case 'did-not-meet':
      return self.notice === 'none' && observed.notice === 'none' ? false : null;
    default:
      return null;
  }
}

// Oldest first. Each known outcome counts for punctuality, but repeat
// meetings give one person only one enjoyment vote and one mention per trait.
export function summarizeImpressions(reports) {
  const witnesses = new Set();
  const enjoyed = new Map();
  const mentions = new Map(traits.map(trait => [trait,new Set()]));
  let punctual = 0, outcomes = 0, cancellations = 0;
  for (const {partnerId, mine, theirs} of reports) {
    if (partnerId == null || partnerId === '') continue;
    if (theirs?.other?.attendance === 'cancelled') cancellations++;
    const arrivedOnTime = onTime(mine?.self, theirs?.other);
    if (arrivedOnTime !== null) {
      witnesses.add(partnerId);
      outcomes++;
      if (arrivedOnTime) punctual++;
    }
    if (!met(mine) || !met(theirs)) continue;
    if (theirs.enjoyment === 'Yes' || theirs.enjoyment === 'No') {
      enjoyed.set(partnerId, theirs.enjoyment === 'Yes');
    }
    if (Array.isArray(theirs.traits)) {
      for (const trait of theirs.traits) mentions.get(trait)?.add(partnerId);
    }
  }
  const positive = [...enjoyed.values()].filter(Boolean).length;
  return {
    reliability: witnesses.size >= minimumPartners ? Math.round(100 * punctual / outcomes) : null,
    enjoyment: enjoyed.size >= minimumPartners ? Math.round(100 * positive / enjoyed.size) : null,
    traits: traits.filter(t => mentions.get(t).size >= minimumPartners)
      .sort((a,b) => mentions.get(b).size - mentions.get(a).size).slice(0,3),
    cancellations,
  };
}

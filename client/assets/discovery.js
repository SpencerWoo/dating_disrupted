export const turn = m =>
  (m?.stage === 'profile' && m.myProfileInterest === null) ||
  (m?.stage === 'photos' && m.myPhotoInterest === null);

export function eventLists(state, {pool = '', filters = {}, query = ''} = {}) {
  const matches = new Map(state.matches.map(m => [m.id, m]));
  const needle = query.trim().toLowerCase();
  const reviewAll = [], picksAll = [];

  // Discover is the server's current eligibility list. A connection alone
  // doesn't imply that the two people can still meet this round.
  for (const p of state.discover) {
    if (!p.shared.some(o => !filters.type || o.type === filters.type)) continue;
    if ((filters.min && p.age < +filters.min) || (filters.max && p.age > +filters.max) ||
        (filters.city && p.city !== filters.city)) continue;
    if (needle && ![p.displayName,p.city,p.interests,p.bio,p.lookingFor]
      .join(' ').toLowerCase().includes(needle)) continue;

    const m = matches.get(p.matchId);
    if (!p.matchId || turn(m)) reviewAll.push(p);
    // A profile pick stays visible even while its newly unlocked photos need a vote.
    if (m?.myProfileInterest > 0 && ['profile','photos','eligible'].includes(m.stage)) picksAll.push(p);
  }

  function inEvent(people) {
    if (!pool) return people;
    return people.filter(p => p.shared.some(o => o.id === pool && (!filters.type || o.type === filters.type)))
      .sort((a,b) => a.eventOrder[pool] - b.eventOrder[pool]);
  }
  return {review:inEvent(reviewAll), picks:inEvent(picksAll), reviewAll, picksAll};
}

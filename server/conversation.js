// Date management and messaging have separate permissions. This policy is
// shared by the inbox, message reads, sends and read receipts.
export function createConversationPolicy(db, now) {
  const plans=db.prepare(`SELECT id,status,starts_at,ends_at,agreed_at,cancelled_at
    FROM dates WHERE match_id=? AND (agreed_at IS NOT NULL OR status='proposed')
    ORDER BY ends_at DESC,rowid DESC`);
  const answers=db.prepare('SELECT body_json FROM feedback WHERE date_id=?');
  const hour=60*60*1000;
  function approved(d) {
    const reports=answers.all(d.id);
    return !d.cancelled_at && d.status==='completed' && reports.length===2 &&
      reports.every(row=>{
        const f=JSON.parse(row.body_json);
        return f.self?.attendance==='met' && f.other?.attendance==='met' &&
          f.respectful==='Yes' && ['Yes','Open to it'].includes(f.chemistry);
      });
  }
  return function conversation(m) {
    const unavailable={chatOpen:false,chatLocked:false,chatDateId:null,chatOpensAt:null,canPlan:false};
    if(m.stage!=='matched') return unavailable;
    const time=now(), dates=plans.all(m.id);
    const past=dates.filter(d=>d.agreed_at!==null && d.ends_at<=time);
    if(past.some(d=>answers.all(d.id).length<2)) return {...unavailable,chatLocked:true};
    const active=dates.find(d=>d.status==='agreed' && d.agreed_at!==null && d.ends_at>time);
    if(active) {
      const opensAt=active.starts_at-hour;
      return {...unavailable,chatOpen:time>=opensAt,chatDateId:active.id,chatOpensAt:opensAt};
    }
    // A follow-up invitation must be confirmed before messaging resumes.
    if(dates.some(d=>d.status==='proposed' && d.starts_at>time)) return unavailable;
    const latest=dates[0];
    if(!latest) return {...unavailable,canPlan:true};
    if(latest.status==='cancelled' || latest.cancelled_at!==null) return unavailable;
    if(past.length) {
      if(!approved(past[0])) return unavailable;
      return {...unavailable,chatOpen:true,canPlan:true,chatDateId:past[0].id};
    }
    return {...unavailable,canPlan:true};
  };
}

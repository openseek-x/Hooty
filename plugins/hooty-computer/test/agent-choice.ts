// Deterministic test-model output only. Real agents use the advertised tool
// and choose from candidate metadata themselves. Only this fixture supplies
// an intent word derived from the synthetic task, never an app ID or a path.
export const pilot = `const ask=request=>tools.hooty__computer__tools__pilot({request});`;
export const tool = `const ask=request=>tools.hooty__computer__tools__native({request});`;
export function choose(intent: string, reason: string) {
	return `
    const options=await ask({op:'candidates'});
    if(!options.candidates)return options.status;
    const eligible=options.candidates.filter(c=>c.name.includes(${JSON.stringify(intent)}));
    if(eligible.length!==1)return 'ambiguous';
    const [target]=eligible;
    const access=target.app ? {status:'granted',targets:[target]} : await ask({op:'open',candidate:target.candidate,reason:${JSON.stringify(reason)}});
    if(!['granted','opened'].includes(access.status))return access.status;
    if(access.targets.length!==1||access.targets[0].name!==target.name)return 'mismatch';
    const [{app}]=access.targets;`;
}

# Dip recovery study. Rules: PREREGISTERED.md. Run in a folder holding px/*.json from fetch.py. Writes result.json.
import json,os,statistics as st
def load(t):
    j=json.load(open(f'px/{t}.json')); a=j['a']; ts=j['t']
    out=[(ts[i],a[i]) for i in range(len(ts)) if a[i] is not None]
    return [x[0] for x in out],[x[1] for x in out]
sd,sc=load('SPY')
spy={d:i for i,d in enumerate(sd)}
def hi252(c):
    h=[None]*len(c)
    for i in range(252,len(c)): h[i]=max(c[i-252:i])
    return h
shi=hi252(sc)
H=[60,120,250]
events=[]
for fn in sorted(os.listdir('px')):
    t=fn[:-5]
    if t=='SPY': continue
    try: d,c=load(t)
    except Exception: continue
    if len(c)<600: continue
    h=hi252(c); last=-999
    for i in range(252,len(c)-250):
        if h[i] is None or c[i]>h[i]*0.85: continue
        if i-last<60: continue
        last=i
        j=spy.get(d[i])
        if j is None or j+250>=len(sc) or shi[j] is None: continue
        depth=1-c[i]/h[i]
        mk=1-sc[j]/shi[j]
        row={'t':t,'month':__import__('datetime').datetime.utcfromtimestamp(d[i]).strftime('%Y-%m'),'depth':depth,'weak':mk>=0.08}
        for k in H:
            # SPY over the same calendar span: use the SPY index offset by trading days (same exchange calendar)
            row[f'x{k}']=(c[i+k]/c[i]-1)-(sc[j+k]/sc[j]-1)
        row['extra']=1-min(c[i+1:i+121])/c[i]
        row['rec']=max(c[i+1:i+251])>=h[i]
        events.append(row)
def grp(dep): return '15-25' if dep<0.25 else '25-40' if dep<0.40 else '40+'
def summ(rs):
    if not rs: return None
    m=lambda k: round(st.median(r[k] for r in rs)*100,1)
    return {'events':len(rs),'stocks':len({r['t'] for r in rs}),'months':len({r['month'] for r in rs}),
        'med60':m('x60'),'med120':m('x120'),'med250':m('x250'),
        'pos120':round(100*sum(r['x120']>0 for r in rs)/len(rs)),
        'extraMed':m('extra'),'extraP25':round(sorted(r['extra'] for r in rs)[len(rs)//4]*100,1),
        'recovered':round(100*sum(r['rec'] for r in rs)/len(rs))}
res={'universe':len({e['t'] for e in events}),'events':len(events),'first':min(e['month'] for e in events),'last':max(e['month'] for e in events)}
for g in ['15-25','25-40','40+']:
    for ctx,flag in [('stock-specific',False),('market-weak',True)]:
        res[f'{g}|{ctx}']=summ([e for e in events if grp(e['depth'])==g and e['weak']==flag])
    res[f'{g}|all']=summ([e for e in events if grp(e['depth'])==g])
res['all']=summ(events)
# the 2020 crash and 2022 bear are the biggest market-weak clusters; report event months share
json.dump(res,open('result.json','w'),indent=1)
print(json.dumps(res,indent=1))

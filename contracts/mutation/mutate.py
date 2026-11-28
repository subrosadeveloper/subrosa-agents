# Sampled mutation run used by the audit (Path 9). Each mutant edits one source line, runs the non-fork suite and
# restores the file; a failing suite = killed. Run it on a scratch copy of contracts/, never on a working tree:
#   python3 -I mutation/mutate.py <copy of contracts> <comma-separated src files> <sample size>
# Audit run before the Elysium port (seed 7, 80 mutants) over src/AgentVault.sol, src/AgentRegistry.sol,
# src/AgentVaultFactory.sol, src/SubscriptionRouter.sol, src/ReceiptBoard.sol, src/adapters/AdapterLib.sol,
# src/adapters/UniswapV4Adapter.sol and a venue gateway since removed (D48): 63 of 80 killed before
# test/MutationKills.t.sol, 79 of 80 after (the one survivor edits a trailing comment, an equivalent mutant).
# Port review r1 sampled src/AgentRegistry.sol and src/prices/PythPriceSource.sol: 77 of 80; the asset-timelock and
# dust round-down survivors are now killed (test_source_swap_waits_out_the_timelock, test_dust_is_valued_at_one_unit_not_zero).
import re, subprocess, sys, random, os
os.chdir(sys.argv[1]); files=sys.argv[2].split(',')
ops=[(r'(?<![<>=!])>=(?!=)','<'),(r'(?<![<>=!])<=(?!=)','>'),(r'(?<![<>=!-])>(?![>=])','<='),(r'(?<![<>=!])<(?![<=])','>='),(r'==','!='),(r'!=','=='),(r'\+(?![+=])','-'),(r'(?<!-)-(?![-=>])','+'),(r'\bif \((.+)\) revert','if (false) revert'),(r'&&','||'),(r'\|\|','&&')]
muts=[]
for f in files:
  src=open(f).read().split('\n')
  for i,l in enumerate(src):
    s=l.strip()
    if s.startswith('//') or s.startswith('*') or s.startswith('/*') or 'pragma' in s or 'import' in s or 'emit ' in s: continue
    for pat,rep in ops:
      for m in re.finditer(pat,l):
        muts.append((f,i,m.start(),m.end(),rep if not pat.startswith(r'\bif') else None,pat))
random.seed(7); random.shuffle(muts); muts=muts[:int(sys.argv[3])]
killed=0;surv=[]
for (f,i,a,b,rep,pat) in muts:
  orig=open(f).read(); lines=orig.split('\n'); l=lines[i]
  if rep is None: nl=re.sub(pat,'if (false) revert',l,count=1)
  else: nl=l[:a]+rep+l[b:]
  lines[i]=nl; open(f,'w').write('\n'.join(lines))
  r=subprocess.run([os.path.expanduser('~/.foundry/bin/forge'),'test','--no-match-path','test/fork/*'],capture_output=True,text=True)
  ok = r.returncode==0
  if not ok: killed+=1
  else: surv.append(f"{f}:{i+1}: {l.strip()} -> {nl.strip()}")
  open(f,'w').write(orig)
print(f"mutants {len(muts)} killed {killed} score {100*killed/max(1,len(muts)):.1f}%")
print("\n".join(surv))

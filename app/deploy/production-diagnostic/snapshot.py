#!/usr/bin/env python3
"""Synthetic CI-only fixed summaries. Raw inspect, routes and logs stay private."""
import ipaddress
import json
import pathlib
import re
import sys


def require(ok):
    if not ok:
        raise ValueError('diagnostic input did not match expected shape')


def walk(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from walk(child)
    elif isinstance(value, list):
        for child in value:
            yield from walk(child)


def config(path):
    obj = json.loads(pathlib.Path(path).read_text())
    handlers = [v for v in walk(obj) if v.get('handler') == 'reverse_proxy']
    require(len(handlers) == 1)
    proxy = handlers[0]
    upstreams = proxy.get('upstreams', [])
    require(len(upstreams) == 1 and upstreams[0].get('dial') == '172.29.42.2:8081')
    transport = proxy.get('transport', {})
    require(transport.get('protocol') == 'http')
    require(transport.get('dial_timeout') in (3000000000, '3s'))
    require(transport.get('response_header_timeout') in (18000000000, '18s'))
    require(proxy.get('load_balancing', {}).get('try_duration', 0) in (0, '0s', None))
    print('DIAG CADDY_ADAPTED site_transport=verified dial_ms=3000 header_ms=18000 retry_duration=0')


def routes(path, role):
    wanted = {'caddy': {'172.29.42.0/24', '172.29.43.0/24'}, 'edge': {'172.29.40.0/24','172.29.42.0/24'}}[role]
    actual = set()
    for line in pathlib.Path(path).read_text().splitlines()[1:]:
        fields = line.split()
        require(len(fields) >= 8)
        dest = ipaddress.IPv4Address(bytes.fromhex(fields[1])[::-1])
        mask = ipaddress.IPv4Address(bytes.fromhex(fields[7])[::-1])
        actual.add(str(ipaddress.IPv4Network((str(dest), str(mask)), strict=False)))
    return len(wanted & actual), len(wanted), int('0.0.0.0/0' in actual)


def cpu(path):
    values={}
    for line in pathlib.Path(path).read_text().splitlines():
        key,val=line.split();require(val.isdigit());values[key]=int(val)
    require('nr_throttled' in values and 'throttled_usec' in values)
    return values['nr_throttled'], values['throttled_usec']


def snapshot(phase, base, current):
    require(phase in ('baseline','down','down-after','recovery'))
    names = ('caddy','edge','web')
    b, c = [json.loads(pathlib.Path(path).read_text()) for path in (base,current)]
    require(isinstance(b,list) and isinstance(c,list) and len(b)==len(c)==3)
    want = [ {'sirius-life-ingress':'172.29.42.3','sirius-life-ci-client':'172.29.43.2'},
             {'sirius-life-ingress':'172.29.42.2','sirius-life-production_web':'172.29.40.3'},
             {'sirius-life-production_web':'172.29.40.2','sirius-life-production_database':None} ]
    for role,old,now,ips in zip(names,b,c,want):
        expected = 0 if role=='web' and phase in ('down','down-after') else 1
        state=now['State'];status=state['Status'];health=state.get('Health',{}).get('Status','none')
        require(status in ('running','exited','created','dead','restarting') and health in ('healthy','unhealthy','starting','none'))
        same=int(old['Id']==now['Id']);running=int(state['Running']);oom=int(state['OOMKilled'])
        networks={n:v.get('IPAddress','') for n,v in now['NetworkSettings']['Networks'].items()}
        correct=int(set(networks)==set(ips) and all(networks[n]==addr if addr else bool(networks[n]) and ipaddress.IPv4Address(networks[n]) in ipaddress.IPv4Network('172.29.41.0/24') for n,addr in ips.items()));restart_same=int(old['RestartCount']==now['RestartCount'])
        old_nets=old['NetworkSettings']['Networks'];new_nets=now['NetworkSettings']['Networks']
        same_networks=int(set(old_nets)==set(new_nets) and all(old_nets[n]['NetworkID']==new_nets[n]['NetworkID'] for n in old_nets))
        same_endpoints=int(set(old_nets)==set(new_nets) and all(old_nets[n]['EndpointID']==new_nets[n]['EndpointID'] for n in old_nets))
        mem,cpus,pids={'caddy':(128,250000000,64),'edge':(128,250000000,100),'web':(512,750000000,100)}[role]
        h=now['HostConfig'];cfg=now['Config']
        caps_ok=int(h['Memory']==mem*1048576 and h['MemorySwap']==h['Memory'] and h['NanoCpus']==cpus and h['PidsLimit']==pids and h['ReadonlyRootfs'] and not h['Privileged'] and not h['PortBindings'] and 'ALL' in h['CapDrop'] and any(flag in h['SecurityOpt'] for flag in ('no-new-privileges','no-new-privileges:true','no-new-privileges=true')) and cfg['User']=='1000:1000')
        print(f'DIAG STATE phase={phase} role={role} status={status} health={health} same_id={same} running={running} oom={oom} expected_ips={correct} same_networks={same_networks} same_endpoints={same_endpoints} restart_same={restart_same} caps_ok={caps_ok}')
        if phase=='baseline':require(same==1 and running==expected and oom==0 and restart_same==1 and correct==1 and same_networks==1 and same_endpoints==1 and caps_ok==1 and (role=='caddy' or health=='healthy'))
    # During outage, differences are evidence rather than suppressed failure.


def logs(phase,path):
    require(phase in ('down','recovery'))
    counts={};classes={};peak={}
    for line in pathlib.Path(path).read_text(errors='replace').splitlines():
        try:v=json.loads(line)
        except ValueError:continue
        if not isinstance(v,dict) or v.get('logger') not in ('http.log.error','http.handlers.reverse_proxy'):continue
        status=v.get('status')
        if status in (502,503,504):counts[status]=counts.get(status,0)+1
        if v.get('level') not in ('error','warn'):continue
        msg=v.get('msg','');msg=msg.lower() if isinstance(msg,str) else ''
        kind='other'
        for token,label in [('timeout awaiting response headers','header-timeout'),('context canceled','context-canceled'),('i/o timeout','io-timeout'),('connection refused','refused'),('connection reset','reset'),('eof','eof')]:
            if token in msg:kind=label;break
        classes[kind]=classes.get(kind,0)+1
        duration=v.get('duration')
        if isinstance(duration,(int,float)) and 0<=duration<=120:peak[kind]=max(peak.get(kind,0),round(duration*1000))
    for n in (502,503,504): print(f'DIAG CADDY_ERRORS phase={phase} status={n} count={counts.get(n,0)}')
    for kind in ('header-timeout','context-canceled','io-timeout','refused','reset','eof','other'):
        print(f'DIAG CADDY_ERROR_CLASS phase={phase} kind={kind} count={classes.get(kind,0)} max_ms={peak.get(kind,0)}')


try:
    mode,*args=sys.argv[1:]
    if mode=='caddy-config':config(*args)
    elif mode=='snapshot':snapshot(*args)
    elif mode=='route-cpu':
        phase,role,route,usage=args;require(phase in ('baseline','down','down-after','recovery') and role in ('caddy','edge'))
        seen,total,default=routes(route,role);throttled,usec=cpu(usage)
        print(f'DIAG ROUTE_CPU phase={phase} role={role} route_matches={seen}/{total} default_route={default} nr_throttled={throttled} throttled_usec={usec}')
        if phase=='baseline':require(seen==total)
    elif mode=='caddy-logs':logs(*args)
    else:require(False)
except (ValueError,TypeError,KeyError,IndexError,OSError):
    print('DIAG snapshot rejected (raw input withheld)',file=sys.stderr)
    sys.exit(1)

#!/usr/bin/env python3
"""Synthetic unit fixtures: exact proof failures and OCI blob/layer integrity."""
import copy
import gzip
import hashlib
import io
import json
from pathlib import Path
import runpy
import tarfile
import tempfile

HERE=Path(__file__).resolve().parent
combined=runpy.run_path(str(HERE/'verify-combined.py'))
archive=runpy.run_path(str(HERE/'verify-archive.py'))


def reject(fn):
    try: fn()
    except (ValueError,TypeError,KeyError,AttributeError,OSError,EOFError,tarfile.TarError): return
    raise AssertionError('unsafe fixture accepted')


def proof_tests():
    sha='a'*40;tree='c'*40;rid=17;attempt=1
    run={'id':rid,'run_attempt':attempt,'head_sha':sha,'head_branch':combined['BRANCH'],'status':'completed','conclusion':'success','event':'push','workflow_id':combined['WORKFLOW_ID'],'path':combined['WORKFLOW_PATH']+'@'+combined['BRANCH'],'head_commit':{'id':sha,'tree_id':tree},'repository':{'full_name':combined['REPO']},'head_repository':{'full_name':combined['REPO']}}
    jobs={'total_count':3,'jobs':[{'name':name,'id':i,'status':'completed','conclusion':'success','run_id':rid,'run_attempt':attempt,'head_sha':sha} for name,i in sorted(combined['EXPECTED_JOB_IDS'].items())]}
    ref={'ref':'refs/heads/'+combined['BRANCH'],'object':{'type':'commit','sha':sha}}
    verify=combined['verify'];assert verify(run,jobs,ref,sha,tree,rid,attempt)['conclusion']=='success'
    for key,value in [('head_sha','b'*40),('head_branch','other'),('event','workflow_dispatch'),('status','in_progress'),('conclusion','failure'),('workflow_id',5),('run_attempt',2),('path','other'),('head_commit',{'id':sha,'tree_id':'d'*40}),('repository',{'full_name':'other'}),('head_repository',{'full_name':'other'})]:
        bad=copy.deepcopy(run);bad[key]=value;reject(lambda:verify(bad,jobs,ref,sha,tree,rid,attempt))
    for key,value in [('id',jobs['jobs'][1]['id']),('id',999),('name','other'),('status','in_progress'),('conclusion','skipped'),('run_id',99),('run_attempt',2),('head_sha','b'*40)]:
        bad=copy.deepcopy(jobs);bad['jobs'][0][key]=value;reject(lambda:verify(run,bad,ref,sha,tree,rid,attempt))
    for bad in [{'total_count':2,'jobs':jobs['jobs'][:2]},{'total_count':4,'jobs':jobs['jobs']+[jobs['jobs'][0]]}]:reject(lambda:verify(run,bad,ref,sha,tree,rid,attempt))
    bad=copy.deepcopy(ref);bad['object']['sha']='b'*40;reject(lambda:verify(run,jobs,bad,sha,tree,rid,attempt))
    optional=copy.deepcopy(jobs);optional['jobs'][0].pop('run_attempt');assert verify(run,optional,ref,sha,tree,rid,attempt)['conclusion']=='success'
    for path in (combined['WORKFLOW_PATH'],combined['WORKFLOW_PATH']+'@refs/heads/'+combined['BRANCH']):
        variant=copy.deepcopy(run);variant['path']=path;assert verify(variant,jobs,ref,sha,tree,rid,attempt)['conclusion']=='success'
    print('Exact combined proof: documented path/attempt variants and mismatch/failed/stale fixtures PASS')


def obj(value): return json.dumps(value,sort_keys=True,separators=(',',':')).encode()
def sha(data): return 'sha256:'+hashlib.sha256(data).hexdigest()
def bpath(d): return 'blobs/sha256/'+d[7:]

def filesystem_layer():
    out=io.BytesIO()
    with tarfile.open(fileobj=out,mode='w') as t:
        data=b'public synthetic fixture';member=tarfile.TarInfo('app/source.txt');member.size=len(data);t.addfile(member,io.BytesIO(data))
    return out.getvalue()


def fixture(kind='production', defect=None):
    data={};expected={};index=[];manifest=[];repos={};rev='b'*40
    uncompressed=filesystem_layer();layer=uncompressed if defect=='raw-layer' else gzip.compress(uncompressed,mtime=0);layer_digest=sha(layer);diff_id=sha(uncompressed)
    if defect=='bad-layer-gzip':layer=layer[:-12];layer_digest=sha(layer)
    data[bpath(layer_digest)]=layer
    names=['production','production-edge'] if kind=='production' else ['browser']
    for name in names:
        tag=f'sirius-life-{name}:{rev}';entrypoint={'production':'runtime.mjs','production-edge':'production-edge.mjs','browser':'deploy/browser.mjs'}[name]
        cfg={'os':'linux','architecture':'arm64' if defect=='wrong-platform' else 'amd64','config':{'User':'node','Entrypoint':['node',entrypoint]},'rootfs':{'type':'layers','diff_ids':['sha256:'+'f'*64 if defect=='wrong-diffid' else diff_id]}}
        cfg_blob=obj(cfg);cfg_digest=sha(cfg_blob);data[bpath(cfg_digest)]=cfg_blob;expected[tag]=cfg_digest
        layer_desc={'mediaType':'application/vnd.oci.image.layer.v1.tar' if defect=='raw-layer' else 'application/vnd.oci.image.layer.v1.tar+gzip','digest':layer_digest,'size':len(layer)+(1 if defect=='wrong-size' else 0)}
        config_desc={'mediaType':'application/vnd.oci.image.config.v1+json','digest':cfg_digest,'size':len(cfg_blob)}
        m={'schemaVersion':2,'config':config_desc,'layers':[layer_desc]};m_blob=obj(m);m_digest=sha(m_blob);data[bpath(m_digest)]=m_blob
        index.append({'mediaType':'application/vnd.oci.image.manifest.v1+json','digest':m_digest,'size':len(m_blob)})
        manifest.append({'Config':bpath(cfg_digest),'RepoTags':[tag if defect!='bad-tag' else 'unexpected:tag'],'Layers':[bpath(layer_digest)]})
        repos[f'sirius-life-{name}']={rev:'synthetic'}
    data['oci-layout']=obj({'imageLayoutVersion':'1.0.0'});data['index.json']=obj({'schemaVersion':2,'manifests':index});data['manifest.json']=obj(manifest);data['repositories']=obj(repos)
    if defect=='bad-blob':data[bpath(layer_digest)]=layer+b'corrupted'
    if defect=='extra-file':data['unexpected.txt']=b'not allowed'
    if defect=='traversal':data['../escape']=b'not allowed'
    if defect=='unused-blob':data[bpath(sha(b'unreferenced'))]=b'unreferenced'
    if defect=='extra-descriptor':data['index.json']=obj({'schemaVersion':2,'manifests':index+[index[0]]})
    return data,expected


def write_tar(path,data,defect=None):
    with tarfile.open(path,'w:gz') as t:
        for name,value in data.items():
            info=tarfile.TarInfo(name);info.size=len(value);t.addfile(info,io.BytesIO(value))
        if defect=='duplicate':
            value=data['manifest.json'];info=tarfile.TarInfo('manifest.json');info.size=len(value);t.addfile(info,io.BytesIO(value))
        if defect=='symlink':
            info=tarfile.TarInfo('evil');info.type=tarfile.SYMTYPE;info.linkname='/etc/passwd';t.addfile(info)


def archive_tests():
    verify=archive['verify']
    with tempfile.TemporaryDirectory() as td:
        path=Path(td)/'image.tar.gz'
        for kind in ('production','qa-browser'):
            data,expected=fixture(kind);write_tar(path,data);o=verify(path,expected,kind)
            assert o['kind']==kind and set(o['images'])==set(expected) and o['archive_bytes']==path.stat().st_size
            for i in o['images'].values():assert len(i['layers'])==1 and i['platform']=='linux/amd64'
        data,expected=fixture(defect='raw-layer');write_tar(path,data);o=verify(path,expected);assert all(i['layers'][0]['blob_digest']==i['layers'][0]['diff_id'] for i in o['images'].values())
        for defect in ('bad-blob','extra-file','traversal','unused-blob','extra-descriptor','bad-tag','wrong-diffid','wrong-size','wrong-platform','bad-layer-gzip','duplicate','symlink'):
            data,expected=fixture(defect=defect);write_tar(path,data,defect);reject(lambda:verify(path,expected))
        print('OCI archive: production+separate QA browser, raw and gzip layers and 12 integrity/layout rejection fixtures PASS')


if __name__=='__main__':
    proof_tests();archive_tests()

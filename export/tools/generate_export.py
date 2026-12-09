#!/usr/bin/env python3
"""
Generates a portable, C3-independent export of the WolverInvolved data model and API from the C3 package sources.

Reads:   pkg80246f5f/src/*.c3typ   (types, fields, methods, docs)
         pkg80246f5f/data/<Type>/*.json   (seed / reference data)
Writes:  export/sql/schema.sql              PostgreSQL DDL (one table per entity type)
         export/sql/seed.sql                The seed data as INSERT statements
         export/json-schema/*.schema.json   JSON Schema (2020-12) for every entity, value, enum, and config type
         export/typescript/types.ts         TypeScript interfaces and union types
         export/openapi/openapi.json        OpenAPI 3.1 description of the backend actions and CRUD endpoints
         export/data/*.csv                  Seed data as CSV
         export/MODEL.md                    Generated reference: every type, field, relationship, and action

Run from the repository root:  python3 export/tools/generate_export.py
Only the Python standard library is needed.
"""

import csv
import glob
import json
import os
import re
from collections import OrderedDict

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PKG = os.path.join(ROOT, 'pkg80246f5f')
SRC = os.path.join(PKG, 'src')
DATA = os.path.join(PKG, 'data')
OUT = os.path.join(ROOT, 'export')

PRIMITIVES = {'string', 'int', 'double', 'boolean', 'datetime', 'binary', 'json', 'float', 'long', 'date'}

SQL_TYPES = {
    'string': 'TEXT', 'int': 'INTEGER', 'long': 'BIGINT', 'double': 'DOUBLE PRECISION', 'float': 'REAL',
    'boolean': 'BOOLEAN', 'datetime': 'TIMESTAMPTZ', 'date': 'DATE', 'binary': 'BYTEA', 'json': 'JSONB',
}
JSON_TYPES = {
    'string': {'type': 'string'}, 'int': {'type': 'integer'}, 'long': {'type': 'integer'},
    'double': {'type': 'number'}, 'float': {'type': 'number'}, 'boolean': {'type': 'boolean'},
    'datetime': {'type': 'string', 'format': 'date-time'}, 'date': {'type': 'string', 'format': 'date'},
    'binary': {'type': 'string', 'contentEncoding': 'base64'}, 'json': {},
}
TS_TYPES = {
    'string': 'string', 'int': 'number', 'long': 'number', 'double': 'number', 'float': 'number',
    'boolean': 'boolean', 'datetime': 'string', 'date': 'string', 'binary': 'string', 'json': 'unknown',
}


# ---------------------------------------------------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------------------------------------------------

def clean_doc(raw):
    """Turns a /** ... */ block into plain text; {@link A#b} becomes A.b."""
    if not raw:
        return ''
    lines = []
    for line in raw.splitlines():
        line = line.strip()
        line = re.sub(r'^/\*\*|\*/$', '', line).strip()
        line = re.sub(r'^\*\s?', '', line)
        lines.append(line)
    text = ' '.join(l for l in lines if l).strip()
    text = re.sub(r'\{@link\s+([^}#\s]+)#([^}\s]+)\}', r'\1.\2', text)
    text = re.sub(r'\{@link\s+([^}\s]+)\}', r'\1', text)
    return text


def parse_value_type(spec):
    """Parses a C3 field value type into a dict describing it."""
    spec = spec.strip()
    vt = {'raw': spec, 'required': False, 'default': None, 'calc': None}
    m = re.match(r'^(.*?)\s+calc\s+(.+)$', spec)
    if m:
        spec, vt['calc'] = m.group(1).strip(), m.group(2).strip()
    m = re.match(r'^(.*?)\s*=\s*(.+)$', spec)
    if m and not spec.startswith('map<'):
        spec, default = m.group(1).strip(), m.group(2).strip()
        vt['default'] = default.strip("'\"")
    if spec.startswith('!'):
        vt['required'] = True
        spec = spec[1:].strip()
    m = re.match(r'^string\s+enum\s+([\w.]+)$', spec)
    if m:
        vt.update(kind='enum', target=m.group(1))
        return vt
    m = re.match(r'^\[([\w.]+)\]\((\w+)\)$', spec)
    if m:
        vt.update(kind='inverse', target=m.group(1), via=m.group(2))
        return vt
    m = re.match(r'^\[([\w.]+)\]$', spec)
    if m:
        vt.update(kind='array', element=m.group(1))
        return vt
    m = re.match(r'^map<\s*([\w.]+)\s*,\s*([\w.]+)\s*>$', spec)
    if m:
        vt.update(kind='map', key=m.group(1), value=m.group(2))
        return vt
    if spec in PRIMITIVES:
        vt.update(kind='primitive', target=spec)
        return vt
    vt.update(kind='ref', target=spec)
    return vt


def split_params(s):
    out, depth, cur = [], 0, ''
    for ch in s:
        if ch in '<[(':
            depth += 1
        elif ch in '>])':
            depth -= 1
        if ch == ',' and depth == 0:
            out.append(cur)
            cur = ''
        else:
            cur += ch
    if cur.strip():
        out.append(cur)
    return [p.strip() for p in out if p.strip()]


def parse_file(path):
    text = open(path, encoding='utf-8').read()
    header = re.search(r'((?:@\w+\([^)]*\)\s*)*)\b(entity\s+type|enum\s+type|type)\s+([\w.]+)'
                       r'(?:\s+mixes\s+([\w.,\s]+?))?\s*\{', text)
    if not header:
        return None
    pre = text[:header.start()]
    docs = re.findall(r'/\*\*.*?\*/', pre, re.S)
    annotations = header.group(1) or ''
    t = OrderedDict(
        name=header.group(3),
        kind={'entity type': 'entity', 'enum type': 'enum', 'type': 'value'}[re.sub(r'\s+', ' ', header.group(2))],
        mixes=[m.strip() for m in (header.group(4) or '').split(',') if m.strip()],
        doc=clean_doc(docs[-1]) if docs else '',
        indexes=[], order=None, fields=[], methods=[], values=[], file=os.path.basename(path),
    )
    if 'Config' in t['mixes']:
        t['kind'] = 'config'
    m = re.search(r'index\s*=\s*\[([^\]]*)\]', annotations)
    if m:
        t['indexes'] = re.findall(r"'([^']+)'", m.group(1))
    m = re.search(r"order\s*=\s*'([^']+)'", annotations)
    if m:
        t['order'] = m.group(1)

    body = text[header.end():text.rfind('}')]
    pending_doc = ''
    for chunk in re.finditer(r'/\*\*.*?\*/|[^\s][^\n]*', body, re.S):
        token = chunk.group(0).strip()
        if not token:
            continue
        if token.startswith('/**'):
            pending_doc = clean_doc(token)
            continue
        if token.startswith('@') or token.startswith('//'):
            continue
        if t['kind'] == 'enum':
            m = re.match(r"^(\w+)\s*=\s*'([^']*)'", token)
            if m:
                t['values'].append({'name': m.group(1), 'value': m.group(2), 'doc': pending_doc})
            pending_doc = ''
            continue
        m = re.match(r'^(\w+)\s*:\s*(member\s+)?function\s*\((.*)\)\s*:\s*(.+?)\s+(js[\w-]*|py[\w-]*)\s*$', token)
        if m:
            params = []
            for p in split_params(m.group(3)):
                pm = re.match(r'^(\w+)\s*:\s*(.+)$', p)
                if pm:
                    params.append({'name': pm.group(1), 'type': parse_value_type(pm.group(2))})
            t['methods'].append({
                'name': m.group(1), 'member': bool(m.group(2)), 'params': params,
                'returns': parse_value_type(m.group(4)), 'language': m.group(5), 'doc': pending_doc,
            })
            pending_doc = ''
            continue
        m = re.match(r'^(\w+)\s*:\s*(.+)$', token)
        if m and '~' not in m.group(2):
            t['fields'].append({'name': m.group(1), 'type': parse_value_type(m.group(2)), 'doc': pending_doc})
        pending_doc = ''
    return t


def load_types():
    types = OrderedDict()
    for path in sorted(glob.glob(os.path.join(SRC, '*.c3typ'))):
        t = parse_file(path)
        if t:
            types[t['name']] = t
    return types


# ---------------------------------------------------------------------------------------------------------------------
# Naming helpers
# ---------------------------------------------------------------------------------------------------------------------

def snake(name):
    s = re.sub(r'(?<=[a-z0-9])([A-Z])', r'_\1', name)
    s = re.sub(r'([A-Z]+)([A-Z][a-z])', r'\1_\2', s)
    return s.replace('.', '_').lower()


def table(type_name):
    return snake(type_name)


def ts_name(type_name):
    return type_name.replace('.', '')


def column(field_name, vt, types):
    if vt['kind'] == 'ref' and types.get(vt['target'], {}).get('kind') == 'entity':
        return snake(field_name) + '_id'
    return snake(field_name)


def schema_file(type_name):
    return type_name + '.schema.json'


# Fields every C3 entity type inherits from the platform.
INHERITED_ENTITY_FIELDS = [
    {'name': 'id', 'type': parse_value_type('!string'), 'doc': 'Unique identifier (primary key).'},
    {'name': 'name', 'type': parse_value_type('string'), 'doc': 'Display name (inherited; meaning is given in the type description).'},
    {'name': 'version', 'type': parse_value_type('int'), 'doc': 'Optimistic-concurrency version, incremented on every write.'},
]


def entity_fields(t):
    return INHERITED_ENTITY_FIELDS + t['fields'] if t['kind'] == 'entity' else t['fields']


# ---------------------------------------------------------------------------------------------------------------------
# SQL
# ---------------------------------------------------------------------------------------------------------------------

def sql_literal(v):
    if v in ('true', 'false'):
        return v.upper()
    if re.match(r'^-?\d+(\.\d+)?$', v or ''):
        return v
    return "'" + str(v).replace("'", "''") + "'"


def gen_sql(types):
    out = [
        '-- WolverInvolved data model as PostgreSQL DDL.',
        '-- Generated by export/tools/generate_export.py from the C3 type definitions (pkg80246f5f/src/*.c3typ).',
        '-- One table per C3 entity type. Enum fields are TEXT with CHECK constraints. Lists of strings are TEXT[];',
        '-- lists of value objects and maps are JSONB. Calc (computed) fields are provided as views at the end.',
        '-- Every table has created_at / updated_at, which C3 keeps in its built-in meta fields.',
        '',
    ]
    fks, indexes, views = [], [], []
    for t in types.values():
        if t['kind'] != 'entity':
            continue
        tbl = table(t['name'])
        cols = []
        if t['doc']:
            out.append('-- ' + t['name'] + ': ' + t['doc'])
        for f in entity_fields(t):
            vt = f['type']
            if vt['kind'] == 'inverse':
                continue
            if vt['calc']:
                views.append((t, f))
                continue
            col = column(f['name'], vt, types)
            if vt['kind'] == 'primitive':
                sqlt = SQL_TYPES.get(vt['target'], 'TEXT')
            elif vt['kind'] == 'enum':
                sqlt = 'TEXT'
            elif vt['kind'] == 'array':
                sqlt = 'TEXT[]' if vt['element'] in ('string',) else (
                    SQL_TYPES[vt['element']] + '[]' if vt['element'] in SQL_TYPES else 'JSONB')
            elif vt['kind'] == 'map':
                sqlt = 'JSONB'
            elif vt['kind'] == 'ref':
                target = types.get(vt['target'])
                if target and target['kind'] == 'entity':
                    sqlt = 'TEXT'
                    fks.append('ALTER TABLE {} ADD CONSTRAINT fk_{}_{} FOREIGN KEY ({}) REFERENCES {} (id);'.format(
                        tbl, tbl, col, col, table(vt['target'])))
                else:
                    sqlt = 'JSONB'
            else:
                sqlt = 'TEXT'
            parts = ['    {:<28} {}'.format(col, sqlt)]
            if f['name'] == 'id':
                parts.append('PRIMARY KEY')
            elif vt['required']:
                parts.append('NOT NULL')
            if vt['default'] is not None:
                default = vt['default']
                if vt['kind'] == 'enum':
                    enum_t = types.get(vt['target'])
                    for ev in (enum_t or {}).get('values', []):
                        if ev['name'] == default:
                            default = ev['value']
                parts.append('DEFAULT ' + sql_literal(default))
            if vt['kind'] == 'enum' and vt['target'] in types:
                allowed = ', '.join(sql_literal(v['value']) for v in types[vt['target']]['values'])
                parts.append('CHECK ({} IN ({}))'.format(col, allowed))
            cols.append(' '.join(parts))
        cols.append('    {:<28} TIMESTAMPTZ NOT NULL DEFAULT now()'.format('created_at'))
        cols.append('    {:<28} TIMESTAMPTZ NOT NULL DEFAULT now()'.format('updated_at'))
        out.append('CREATE TABLE {} (\n{}\n);'.format(tbl, ',\n'.join(cols)))
        for f in entity_fields(t):
            if f['doc'] and f['type']['kind'] != 'inverse' and not f['type']['calc']:
                out.append("COMMENT ON COLUMN {}.{} IS {};".format(
                    tbl, column(f['name'], f['type'], types), sql_literal(f['doc'])))
        if t['doc']:
            out.append('COMMENT ON TABLE {} IS {};'.format(tbl, sql_literal(t['doc'])))
        out.append('')
        fields_by_name = {f['name']: f for f in t['fields']}
        for idx in t['indexes']:
            cols_ = [column(c.strip(), fields_by_name[c.strip()]['type'], types) if c.strip() in fields_by_name
                     else snake(c.strip()) for c in idx.split(',')]
            indexes.append('CREATE INDEX idx_{}_{} ON {} ({});'.format(tbl, '_'.join(cols_), tbl, ', '.join(cols_)))

    out.append('-- Foreign keys (added after all tables exist).')
    out.extend(fks)
    out.append('')
    out.append('-- Indexes declared on the C3 types (@db(index=...)).')
    out.extend(indexes)
    out.append('')
    if views:
        out.append('-- Computed (calc) fields.')
        for t, f in views:
            m = re.match(r'^count\((\w+)\)$', f['type']['calc'])
            inverse = next((x for x in t['fields'] if x['name'] == (m.group(1) if m else None)), None)
            if m and inverse and inverse['type']['kind'] == 'inverse':
                child = table(inverse['type']['target'])
                fk_col = snake(inverse['type']['via']) + '_id'
                out.append('-- {}.{}: {}'.format(t['name'], f['name'], f['doc']))
                out.append('CREATE VIEW {tbl}_{col} AS\n    SELECT p.id AS {tbl}_id, COUNT(c.id)::INTEGER AS {col}\n'
                           '    FROM {tbl} p LEFT JOIN {child} c ON c.{fk} = p.id\n    GROUP BY p.id;'.format(
                               tbl=table(t['name']), col=snake(f['name']), child=child, fk=fk_col))
            else:
                out.append('-- {}.{} is computed: {}'.format(t['name'], f['name'], f['type']['calc']))
        out.append('')
    return '\n'.join(out) + '\n'


# ---------------------------------------------------------------------------------------------------------------------
# JSON Schema
# ---------------------------------------------------------------------------------------------------------------------

def json_for(vt, types):
    k = vt['kind']
    if k == 'primitive':
        return dict(JSON_TYPES.get(vt['target'], {}))
    if k == 'enum':
        return {'$ref': schema_file(vt['target'])}
    if k == 'array':
        el = vt['element']
        item = dict(JSON_TYPES[el]) if el in JSON_TYPES else json_for({'kind': 'ref', 'target': el}, types)
        return {'type': 'array', 'items': item}
    if k == 'inverse':
        return {'type': 'array', 'items': json_for({'kind': 'ref', 'target': vt['target']}, types),
                'description': 'Read-only: the {} rows whose {} points here.'.format(vt['target'], vt['via'])}
    if k == 'map':
        val = dict(JSON_TYPES[vt['value']]) if vt['value'] in JSON_TYPES else {'$ref': schema_file(vt['value'])}
        return {'type': 'object', 'additionalProperties': val}
    if k == 'ref':
        target = types.get(vt['target'])
        if target and target['kind'] == 'entity':
            return {'description': 'Reference to {} (only id is required).'.format(vt['target']),
                    'anyOf': [{'$ref': schema_file(vt['target'])},
                              {'type': 'object', 'properties': {'id': {'type': 'string'}}, 'required': ['id']}]}
        if target:
            return {'$ref': schema_file(vt['target'])}
        return {'description': 'Platform type ' + vt['target']}
    return {}


def typed_default(vt, types):
    """The field default as a JSON value of the field's type (enum defaults by name become their value)."""
    d = vt['default']
    if vt['kind'] == 'enum':
        for ev in types.get(vt['target'], {}).get('values', []):
            if ev['name'] == d:
                return ev['value']
        return d
    target = vt.get('target')
    if target in ('int', 'long'):
        return int(d)
    if target in ('double', 'float'):
        return float(d)
    if target == 'boolean':
        return d == 'true'
    return d


def gen_json_schemas(types):
    files = {}
    for t in types.values():
        base = {'$schema': 'https://json-schema.org/draft/2020-12/schema', '$id': schema_file(t['name']),
                'title': t['name'], 'description': t['doc'], 'x-c3-kind': t['kind']}
        if t['kind'] == 'enum':
            base['type'] = 'string'
            base['enum'] = [v['value'] for v in t['values']]
            base['x-enum-descriptions'] = {v['value']: v['doc'] for v in t['values']}
        else:
            props, required = OrderedDict(), []
            for f in entity_fields(t):
                p = json_for(f['type'], types)
                if f['doc']:
                    p = dict(p, description=(p.get('description', '') + ' ' + f['doc']).strip())
                if f['type']['default'] is not None:
                    p['default'] = typed_default(f['type'], types)
                if f['type']['calc']:
                    p['readOnly'] = True
                    p['x-calc'] = f['type']['calc']
                if f['type']['kind'] == 'inverse':
                    p['readOnly'] = True
                props[f['name']] = p
                if f['type']['required'] and f['name'] != 'id':
                    required.append(f['name'])
            if t['kind'] == 'entity':
                props['meta'] = {'type': 'object', 'readOnly': True, 'description': 'Platform-maintained metadata.',
                                 'properties': {'created': {'type': 'string', 'format': 'date-time'},
                                                'updated': {'type': 'string', 'format': 'date-time'}}}
            base['type'] = 'object'
            base['properties'] = props
            if required:
                base['required'] = required
        files[schema_file(t['name'])] = base
    return files


# ---------------------------------------------------------------------------------------------------------------------
# TypeScript
# ---------------------------------------------------------------------------------------------------------------------

def ts_for(vt, types):
    k = vt['kind']
    if k == 'primitive':
        return TS_TYPES.get(vt['target'], 'unknown')
    if k == 'enum':
        return ts_name(vt['target'])
    if k == 'array':
        el = vt['element']
        inner = TS_TYPES[el] if el in TS_TYPES else ts_for({'kind': 'ref', 'target': el}, types)
        return inner + '[]'
    if k == 'inverse':
        return ts_for({'kind': 'ref', 'target': vt['target']}, types) + '[]'
    if k == 'map':
        val = TS_TYPES.get(vt['value'], ts_name(vt['value']))
        return 'Record<{}, {}>'.format(TS_TYPES.get(vt['key'], 'string'), val)
    if k == 'ref':
        target = types.get(vt['target'])
        if target and target['kind'] == 'entity':
            return '(Partial<{0}> & Ref)'.format(ts_name(vt['target']))
        if target:
            return ts_name(vt['target'])
        return 'unknown'
    return 'unknown'


def gen_typescript(types):
    out = ['/*', ' * WolverInvolved data model as TypeScript types.',
           ' * Generated by export/tools/generate_export.py from the C3 type definitions (pkg80246f5f/src/*.c3typ).',
           ' * Dotted C3 names drop the dots: Club.RecruitmentEvent -> ClubRecruitmentEvent.',
           ' * Datetimes are ISO 8601 strings. References to other entities need at least an `id`.', ' */', '',
           '/** A reference to another entity; only `id` is required. */',
           'export interface Ref {', '  id: string;', '}', '',
           '/** Platform-maintained metadata on every entity. */',
           'export interface Meta {', '  created?: string;', '  updated?: string;', '}', '']
    for t in types.values():
        if t['doc']:
            out.append('/** {}: {} */'.format(t['name'], t['doc']))
        if t['kind'] == 'enum':
            out.append('export type {} = {};'.format(ts_name(t['name']), ' | '.join(
                json.dumps(v['value']) for v in t['values'])))
            out.append('export const {}_VALUES: {}[] = [{}];'.format(
                ts_name(t['name']).upper(), ts_name(t['name']), ', '.join(json.dumps(v['value']) for v in t['values'])))
            out.append('')
            continue
        out.append('export interface {} {{'.format(ts_name(t['name'])))
        for f in entity_fields(t):
            if f['doc']:
                out.append('  /** {} */'.format(f['doc'].replace('*/', '* /')))
            optional = '' if (f['name'] == 'id' or (f['type']['required'] and t['kind'] != 'entity')) else '?'
            ro = 'readonly ' if f['type']['calc'] or f['type']['kind'] == 'inverse' else ''
            out.append('  {}{}{}: {};'.format(ro, f['name'], optional, ts_for(f['type'], types)))
        if t['kind'] == 'entity':
            out.append('  readonly meta?: Meta;')
        out.append('}')
        out.append('')
    return '\n'.join(out)


# ---------------------------------------------------------------------------------------------------------------------
# OpenAPI
# ---------------------------------------------------------------------------------------------------------------------

def schema_ref(vt, types):
    s = json_for(vt, types)
    return json.loads(json.dumps(s).replace('"$ref": "', '"$ref": "#/components/schemas/').replace('.schema.json"', '"'))


def gen_openapi(types):
    components = {}
    for name, sch in gen_json_schemas(types).items():
        s = json.loads(json.dumps(sch).replace('"$ref": "', '"$ref": "#/components/schemas/').replace(
            '.schema.json"', '"'))
        for k in ('$schema', '$id'):
            s.pop(k, None)
        components[name.replace('.schema.json', '')] = s
    components['ActionEnvelope'] = {
        'type': 'object', 'description': 'Request body for every action. `thisArg` is the record a member action '
        'runs on (`{"id": ...}`) or null for static actions; `args` are the positional parameters in order.',
        'properties': {'thisArg': {}, 'args': {'type': 'array'}, 'kwargs': {'type': 'object'}}}
    components['FetchSpec'] = {
        'type': 'object', 'description': 'Query options for fetch.',
        'properties': {'filter': {'type': 'string', 'description': 'Filter expression, e.g. club.id == "club_hack-blue"'},
                       'include': {'type': 'string', 'description': 'Comma-separated fields, dot paths for references'},
                       'order': {'type': 'string', 'description': 'e.g. ascending(name), descending(meta.created)'},
                       'limit': {'type': 'integer'}, 'offset': {'type': 'integer'}}}
    components['FetchResult'] = {'type': 'object', 'properties': {'objs': {'type': 'array'}, 'count': {'type': 'integer'}}}

    paths = OrderedDict()

    def action(type_name, name, summary, description, this_schema, arg_items, response):
        body = {'type': 'object', 'required': ['args'], 'properties': OrderedDict([
            ('thisArg', this_schema),
            ('args', {'type': 'array', 'prefixItems': arg_items, 'minItems': 0, 'maxItems': len(arg_items)}),
            ('kwargs', {'type': 'object'})])}
        paths['/api/8/{}/{}'.format(type_name, name)] = {'post': OrderedDict([
            ('tags', [type_name]), ('operationId', '{}_{}'.format(ts_name(type_name), name)),
            ('summary', summary), ('description', description),
            ('parameters', [{'name': 'x-request-envelope', 'in': 'header', 'required': True,
                             'schema': {'type': 'string', 'enum': ['true']}}]),
            ('requestBody', {'required': True, 'content': {'application/json': {'schema': body}}}),
            ('responses', {'200': {'description': 'Success', 'content': {'application/json': {'schema': response}}},
                           '204': {'description': 'No content (null result)'},
                           '4XX': {'description': 'Error; the body has a `message`.'},
                           '5XX': {'description': 'Error; the body has a `message`.'}})])}

    id_only = {'type': 'object', 'properties': {'id': {'type': 'string'}}, 'required': ['id']}
    for t in types.values():
        for m in t['methods']:
            arg_items = []
            for p in m['params']:
                s = schema_ref(p['type'], types)
                s['title'] = p['name']
                if p['type']['required']:
                    s['description'] = (s.get('description', '') + ' Required.').strip()
                arg_items.append(s)
            first = m['doc'].split('. ')[0].rstrip('.') + '.' if m['doc'] else m['name']
            desc = m['doc'] + '\n\nImplemented in {} ({} action).'.format(
                'Python' if m['language'].startswith('py') else 'JavaScript', 'member' if m['member'] else 'static')
            action(t['name'], m['name'], first[:120], desc, id_only if m['member'] else {'type': 'null'}, arg_items,
                   schema_ref(m['returns'], types))
        if t['kind'] == 'entity':
            ref = {'$ref': '#/components/schemas/' + t['name']}
            action(t['name'], 'fetch', 'List {} records'.format(t['name']), 'Built-in query.', {'type': 'null'},
                   [{'$ref': '#/components/schemas/FetchSpec', 'title': 'spec'}],
                   {'allOf': [{'$ref': '#/components/schemas/FetchResult'},
                              {'properties': {'objs': {'type': 'array', 'items': ref}}}]})
            action(t['name'], 'create', 'Create a {}'.format(t['name']), 'Built-in create; the record is thisArg.',
                   ref, [], ref)
            action(t['name'], 'merge', 'Update fields of a {}'.format(t['name']),
                   'Built-in partial update; thisArg has the id and the fields to change. Optional args[0] = '
                   '{"include": "field, field"} also writes listed fields that are null.', ref,
                   [{'type': 'object', 'title': 'spec'}], ref)
            action(t['name'], 'remove', 'Delete a {}'.format(t['name']), 'Built-in delete by id.', id_only, [],
                   {'type': 'boolean'})
    return OrderedDict([
        ('openapi', '3.1.0'),
        ('info', {'title': 'WolverInvolved API', 'version': '1.0.0', 'description':
                  'Backend actions of the WolverInvolved C3 application, generated from its type definitions. Every '
                  'call is POST /api/8/{Type}/{action} with a {thisArg, args, kwargs} envelope body. On C3, '
                  'authentication is the platform session; a re-implementation can keep these routes or map each '
                  'action to its own REST endpoint.'}),
        ('paths', paths),
        ('components', {'schemas': components}),
    ])


# ---------------------------------------------------------------------------------------------------------------------
# Seed data as CSV
# ---------------------------------------------------------------------------------------------------------------------

def flat_value(v):
    if v is None:
        return ''
    if isinstance(v, dict):
        return v.get('id', json.dumps(v, ensure_ascii=False)) if set(v.keys()) <= {'id'} else json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        if all(isinstance(x, str) for x in v):
            return '|'.join(v)
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, bool):
        return 'true' if v else 'false'
    return v


def gen_csv(types):
    written = {}
    for d in sorted(glob.glob(os.path.join(DATA, '*'))):
        type_name = os.path.basename(d)
        rows = []
        for f in sorted(glob.glob(os.path.join(d, '*.json'))):
            data = json.load(open(f, encoding='utf-8'))
            rows.extend(data if isinstance(data, list) else [data])
        if not rows:
            continue
        t = types.get(type_name, {'fields': []})
        fields_by_name = {f['name']: f for f in t.get('fields', [])}
        keys = []
        for r in rows:
            for k in r:
                if k not in keys:
                    keys.append(k)
        order = ['id', 'name'] + [f['name'] for f in t.get('fields', [])]
        keys.sort(key=lambda k: order.index(k) if k in order else len(order))
        headers = [column(k, fields_by_name[k]['type'], types) if k in fields_by_name else snake(k) for k in keys]
        path = os.path.join(OUT, 'data', type_name + '.csv')
        with open(path, 'w', newline='', encoding='utf-8') as fh:
            w = csv.writer(fh)
            w.writerow(headers)
            for r in rows:
                w.writerow([flat_value(r.get(k)) for k in keys])
        written[type_name] = len(rows)
    return written


# ---------------------------------------------------------------------------------------------------------------------
# Seed data as SQL inserts
# ---------------------------------------------------------------------------------------------------------------------

def sql_value(v, vt, types):
    if v is None:
        return 'NULL'
    k = vt['kind'] if vt else 'primitive'
    if k == 'ref' and isinstance(v, dict) and types.get(vt['target'], {}).get('kind') == 'entity':
        return sql_literal(v.get('id'))
    if k == 'array' and vt['element'] == 'string':
        return 'ARRAY[{}]::TEXT[]'.format(', '.join(sql_literal(x) for x in v)) if v else "'{}'::TEXT[]"
    if isinstance(v, (dict, list)):
        return sql_literal(json.dumps(v, ensure_ascii=False)) + '::JSONB'
    if isinstance(v, bool):
        return 'TRUE' if v else 'FALSE'
    if isinstance(v, (int, float)):
        return str(v)
    return sql_literal(str(v))


def gen_seed_sql(types):
    out = ['-- WolverInvolved seed data as SQL inserts (same rows as export/data/*.csv).',
           '-- Generated by export/tools/generate_export.py from pkg80246f5f/data/. Load after schema.sql.', '',
           'BEGIN;', 'SET CONSTRAINTS ALL DEFERRED;', '']
    # Parents before children so foreign keys hold without deferral.
    order = ['Club', 'StudentProfile', 'Club.Contact', 'Club.RecruitmentEvent', 'Club.OutreachTemplate',
             'Club.Candidate', 'StudentProfile.ClubApplication', 'StudentProfile.EventAttendance']
    dirs = {os.path.basename(d): d for d in glob.glob(os.path.join(DATA, '*'))}
    for type_name in order + sorted(set(dirs) - set(order)):
        if type_name not in dirs or type_name not in types:
            continue
        t = types[type_name]
        fields = {f['name']: f for f in entity_fields(t)}
        rows = []
        for f in sorted(glob.glob(os.path.join(dirs[type_name], '*.json'))):
            data = json.load(open(f, encoding='utf-8'))
            rows.extend(data if isinstance(data, list) else [data])
        out.append('-- {} ({} rows)'.format(type_name, len(rows)))
        for r in rows:
            keys = [k for k in r if k in fields and fields[k]['type']['kind'] != 'inverse']
            cols = [column(k, fields[k]['type'], types) for k in keys]
            vals = [sql_value(r[k], fields[k]['type'], types) for k in keys]
            out.append('INSERT INTO {} ({}) VALUES ({});'.format(table(type_name), ', '.join(cols), ', '.join(vals)))
        out.append('')
    out.append('COMMIT;')
    return '\n'.join(out) + '\n'


# ---------------------------------------------------------------------------------------------------------------------
# Markdown reference
# ---------------------------------------------------------------------------------------------------------------------

def md_type(vt):
    k = vt['kind']
    req = ' (required)' if vt['required'] else ''
    if k == 'enum':
        s = 'enum `{}`'.format(vt['target'])
    elif k == 'array':
        s = 'list of `{}`'.format(vt['element'])
    elif k == 'inverse':
        s = 'list of `{}` (via `{}`)'.format(vt['target'], vt['via'])
    elif k == 'map':
        s = 'map `{}` → `{}`'.format(vt['key'], vt['value'])
    elif k == 'ref':
        s = '`{}`'.format(vt['target'])
    else:
        s = vt.get('target', vt['raw'])
    if vt['calc']:
        s += ', computed: `{}`'.format(vt['calc'])
    if vt['default'] is not None:
        s += ', default `{}`'.format(vt['default'])
    return s + req


def esc(s):
    return (s or '').replace('|', '\\|').replace('\n', ' ')


def gen_markdown(types, csv_counts):
    out = ['# WolverInvolved data model reference', '',
           'Generated by `export/tools/generate_export.py` from `pkg80246f5f/src/*.c3typ`. Do not edit by hand; '
           're-run the script after changing the C3 types. See `OVERVIEW.md` for how the pieces fit together.', '']
    groups = [('entity', 'Entities (database tables)'), ('value', 'Value types (method inputs and results)'),
              ('enum', 'Enumerations'), ('config', 'Configuration (admin settings)')]
    out.append('## Contents')
    out.append('')
    for kind, title in groups:
        names = [t['name'] for t in types.values() if t['kind'] == kind]
        out.append('- **{}**: {}'.format(title, ', '.join('[{}](#{})'.format(n, n.lower().replace('.', '')) for n in names)))
    out.append('')

    out.append('## Relationships')
    out.append('')
    out.append('```mermaid')
    out.append('erDiagram')
    for t in types.values():
        if t['kind'] != 'entity':
            continue
        for f in t['fields']:
            vt = f['type']
            if vt['kind'] == 'ref' and types.get(vt['target'], {}).get('kind') == 'entity':
                card = '}o--||' if vt['required'] else '}o--o|'
                out.append('    {} {} {} : "{}"'.format(ts_name(t['name']), card, ts_name(vt['target']), f['name']))
    out.append('```')
    out.append('')

    for kind, title in groups:
        out.append('## ' + title)
        out.append('')
        for t in [x for x in types.values() if x['kind'] == kind]:
            out.append('### ' + t['name'])
            out.append('')
            if t['doc']:
                out.append(t['doc'])
                out.append('')
            if kind == 'entity':
                out.append('SQL table: `{}`.{}'.format(table(t['name']), ' Seed rows: {} (`data/{}.csv`).'.format(
                    csv_counts[t['name']], t['name']) if t['name'] in csv_counts else ''))
                if t['indexes']:
                    out.append(' Indexed on: ' + ', '.join('`{}`'.format(i) for i in t['indexes']) + '.')
                out.append('')
            if kind == 'enum':
                out.append('| Value | Meaning |')
                out.append('| --- | --- |')
                for v in t['values']:
                    out.append('| `{}` | {} |'.format(v['value'], esc(v['doc'])))
                out.append('')
                continue
            out.append('| Field | Type | Description |')
            out.append('| --- | --- | --- |')
            for f in entity_fields(t):
                out.append('| `{}` | {} | {} |'.format(f['name'], esc(md_type(f['type'])), esc(f['doc'])))
            out.append('')
            if t['methods']:
                out.append('**Actions**')
                out.append('')
                for m in t['methods']:
                    params = ', '.join('{}{}: {}'.format(p['name'], '' if p['type']['required'] else '?',
                                                         p['type']['raw'].lstrip('!')) for p in m['params'])
                    out.append('- `{}{}({})` → `{}` ({}). {}'.format(
                        '' if m['member'] else 'static ', m['name'], params, m['returns']['raw'],
                        'Python' if m['language'].startswith('py') else 'JavaScript', m['doc']))
                out.append('')
    return '\n'.join(out) + '\n'


# ---------------------------------------------------------------------------------------------------------------------

def main():
    types = load_types()
    for sub in ('sql', 'json-schema', 'typescript', 'openapi', 'data'):
        os.makedirs(os.path.join(OUT, sub), exist_ok=True)
    for old in glob.glob(os.path.join(OUT, 'json-schema', '*.json')) + glob.glob(os.path.join(OUT, 'data', '*.csv')):
        os.remove(old)

    open(os.path.join(OUT, 'sql', 'schema.sql'), 'w', encoding='utf-8').write(gen_sql(types))
    open(os.path.join(OUT, 'sql', 'seed.sql'), 'w', encoding='utf-8').write(gen_seed_sql(types))
    for name, schema in gen_json_schemas(types).items():
        with open(os.path.join(OUT, 'json-schema', name), 'w', encoding='utf-8') as fh:
            json.dump(schema, fh, indent=2, ensure_ascii=False)
            fh.write('\n')
    open(os.path.join(OUT, 'typescript', 'types.ts'), 'w', encoding='utf-8').write(gen_typescript(types))
    with open(os.path.join(OUT, 'openapi', 'openapi.json'), 'w', encoding='utf-8') as fh:
        json.dump(gen_openapi(types), fh, indent=2, ensure_ascii=False)
        fh.write('\n')
    counts = gen_csv(types)
    open(os.path.join(OUT, 'MODEL.md'), 'w', encoding='utf-8').write(gen_markdown(types, counts))

    kinds = {}
    for t in types.values():
        kinds[t['kind']] = kinds.get(t['kind'], 0) + 1
    methods = sum(len(t['methods']) for t in types.values())
    print('Types: {} | actions: {} | seed files: {}'.format(
        ', '.join('{} {}'.format(v, k) for k, v in sorted(kinds.items())), methods,
        ', '.join('{} ({})'.format(k, v) for k, v in counts.items())))


if __name__ == '__main__':
    main()

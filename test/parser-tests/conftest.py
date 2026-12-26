"""Test bootstrap: register the workspace packages as importable names.

``B.Parser/architecture`` is the ``myangustis_parser`` package and
``A.Engine/architecture`` holds ``myangustis_engine``; a plain checkout has
neither on ``sys.path``, so tests import them the same way ``main.py`` does.
"""
import importlib.util
import os
import sys

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

for _path in (os.path.join(_ROOT, 'B.Parser'),
              os.path.join(_ROOT, 'A.Engine', 'architecture')):
    if _path not in sys.path:
        sys.path.insert(0, _path)

if 'myangustis_parser' not in sys.modules:
    _init = os.path.join(_ROOT, 'B.Parser', 'architecture', '__init__.py')
    _spec = importlib.util.spec_from_file_location(
        'myangustis_parser', _init,
        submodule_search_locations=[os.path.dirname(_init)])
    if _spec is not None and _spec.loader is not None:
        _module = importlib.util.module_from_spec(_spec)
        sys.modules['myangustis_parser'] = _module
        _spec.loader.exec_module(_module)

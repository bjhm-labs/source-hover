from edge_cases import (Service, async_func, backslash_continuation, column_zero_inside, decorated,
                        multi_line_signature, nested, one_liner, tab_indented, trailing_comment,
                        with_docstring)

service = Service()
with_docstring(1, 2)
async_func("u")
decorated(1)
one_liner(1)
multi_line_signature(1)
column_zero_inside()
nested()
trailing_comment()
backslash_continuation()
service.method(1)
Service.static_method()
service.async_method()
tab_indented()

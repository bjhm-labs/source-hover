"""본문 추출 경계 사례. 각 함수의 첫 줄에는 case:이름, 마지막 줄에는 END:이름 표시가 있다."""

import functools


def unrelated_before():
    return 0


# case:with_docstring
# 설명 주석 두 번째 줄
def with_docstring(a, b):
    """docstring 안의 덜 들여쓴 줄과 특수 문자.

def fake(): 이 줄은 docstring 이다
# 이것도 주석이 아니다
    """
    text = "문자열 안의 # 은 주석이 아니다"

    return a + b  # END:with_docstring


# case:async_func
async def async_func(url):
    result = await fetch(url)
    return result  # END:async_func


# case:decorated
@functools.lru_cache(
    maxsize=128,
    typed=False,
)
# 데코레이터 사이 주석
@staticmethod
def decorated(x):
    return x * 2  # END:decorated


# case:one_liner
def one_liner(x): return x + 1  # END:one_liner


# case:multi_line_signature
def multi_line_signature(
    first: int,
    second: dict = {"a": 1, "b": 2},
) -> dict[str, int]:
    return {"first": first, **second}  # END:multi_line_signature


# case:column_zero_inside
def column_zero_inside():
    sql = """
SELECT *
FROM GAME
"""
    values = [
1, 2, 3,
]
    return sql, values  # END:column_zero_inside


# case:nested
def nested():
    def inner():
        return 1

    class Local:
        pass
    return inner()  # END:nested


# case:trailing_comment
def trailing_comment():
    value = 1
    return value

    # 본문 끝의 들여쓴 주석  END:trailing_comment


# ==== case:backslash_continuation
# 다음 함수의 설명 주석 (앞 함수에 포함되면 안 된다)
# ====
def backslash_continuation():
    total = 1 + \
2 + 3
    return total  # END:backslash_continuation


class Service:
    """메서드 검증용 클래스."""

    # case:method
    def method(self, value):
        if value:
            return value
        return None  # END:method

    # case:static_method
    @staticmethod
    def static_method():
        return "static"  # END:static_method

    # case:async_method
    async def async_method(self):
        return await self.method(1)  # END:async_method


# case:tab_indented
def tab_indented():
	value = 1
	return value  # END:tab_indented

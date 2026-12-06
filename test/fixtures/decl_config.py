"""복사 검증용 짧은 설정 파일."""

SEARCH_TOP_K = 10        # BM25·벡터 검색, 최종 결합의 개수 상한
RRF_CANDIDATE_K = 20     # SQL 키워드 검색과 결합용 벡터 검색의 후보 상한
RRF_C	= 60	# 탭으로 정렬한 보정 상수
MARKUP = "<b>a</b> & b"  # HTML 특수 문자

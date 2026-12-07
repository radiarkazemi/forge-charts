from rest_framework.response import Response
from rest_framework.views import APIView
from apps.core.permissions import CanRefresh
from .services import get_xauusd, refresh_xauusd

class XauUsdView(APIView):
    def get(self, request):
        data = get_xauusd()
        if not data:
            return Response({"detail": "XAUUSD unavailable"}, status=503)
        return Response(data)

class ForexRefreshView(APIView):
    permission_classes = [CanRefresh]
    def post(self, request):
        data = refresh_xauusd()
        if not data:
            return Response({"detail": "refresh failed"}, status=503)
        return Response(data)

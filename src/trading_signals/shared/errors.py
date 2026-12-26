"""Exceções públicas do motor."""


class InvalidDataError(ValueError):
    """Dados de entrada inválidos, inconsistentes ou fora da ordem esperada.

    Herda de :class:`ValueError` para que chamadores possam tratar erros de
    validação sem depender de tipos específicos do projeto.
    """
